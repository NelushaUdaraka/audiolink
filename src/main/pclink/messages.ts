import {
  LATENCY_MAX,
  LATENCY_MIN,
  type AppOption,
  type DeviceOption,
  type MediaSignal,
  type PcChoices,
  type PcInfo,
  type Role,
  type SharedState,
  type SourceChoice,
  type SourceDevice,
} from '../../pclink-types.ts';

/** Raise this when an older version could not understand a message. */
export const PROTOCOL = 1;

export type LinkMessage =
  | { t: 'ready' }
  | { t: 'shared'; shared: SharedState }
  | { t: 'set-shared'; shared: SharedState }
  | { t: 'info'; info: PcInfo }
  | { t: 'choose'; choices: Partial<PcChoices> }
  | { t: 'refresh-apps' }
  | { t: 'signal'; signal: MediaSignal }
  | { t: 'bye' };

// Everything below checks data from the network. Each function returns a clean
// copy with only known fields, or null when a required field is wrong.

type Fields = Record<string, unknown>;

export function fields(value: unknown): Fields | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null;
}

export function text(value: unknown, maxLength = 300): string | null {
  return typeof value === 'string' && value.length <= maxLength ? value : null;
}

export function portNumber(value: unknown): number | null {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535 ? (value as number) : null;
}

export function role(value: unknown): Role | null {
  return value === 'gaming' || value === 'streaming' ? value : null;
}

export function latency(value: unknown): number | null {
  return Number.isInteger(value) && (value as number) >= LATENCY_MIN && (value as number) <= LATENCY_MAX
    ? (value as number)
    : null;
}

export function sourceChoice(value: unknown): SourceChoice | null {
  const source = fields(value);
  const inside = source?.kind === 'device' ? source : source?.kind === 'all' ? fields(source.device) : null;
  const chosen = inside && device(inside);
  if (chosen) return { kind: 'device', ...chosen };
  if (source?.kind === 'all' || source?.kind === 'foreground') return { kind: source.kind };
  const path = text(source?.path, 1024);
  const title = text(source?.title, 1024);
  return source?.kind === 'app' && path !== null && title !== null ? { kind: 'app', path, title } : null;
}

/** A device travels inside "all audio", which versions before 0.20 understand. */
function sentSource(source: SourceChoice): object {
  return source.kind === 'device' ? { kind: 'all', device: { id: source.id, label: source.label } } : source;
}

/** The message as it travels, for linkMessage to read on the other PC. */
export function sentMessage(message: LinkMessage): object {
  if (message.t === 'info') return { ...message, info: { ...message.info, source: sentSource(message.info.source) } };
  if (message.t === 'choose' && message.choices.source)
    return { ...message, choices: { ...message.choices, source: sentSource(message.choices.source) } };
  return message;
}

function list<T>(value: unknown, parse: (entry: Fields) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 200).flatMap((entry) => {
    const known = fields(entry);
    const parsed = known && parse(known);
    return parsed ? [parsed] : [];
  });
}

function device(entry: Fields): DeviceOption | null {
  const id = text(entry.id);
  const label = text(entry.label);
  return id !== null && label !== null ? { id, label } : null;
}

function sourceDevice(entry: Fields): SourceDevice | null {
  const known = device(entry);
  return known && { ...known, input: entry.input === true };
}

function appOption(entry: Fields): AppOption | null {
  const path = text(entry.path, 1024);
  const title = text(entry.title, 1024);
  if (path === null || title === null) return null;
  const icon = text(entry.icon, 50_000) ?? '';
  return { path, title, icon: /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(icon) ? icon : '' };
}

export function pcInfo(value: unknown): PcInfo | null {
  const info = fields(value);
  const source = sourceChoice(info?.source);
  if (!info || !source) return null;
  return {
    source,
    outputId: text(info.outputId) ?? '',
    micId: text(info.micId) ?? '',
    micOutputId: text(info.micOutputId) ?? '',
    apps: list(info.apps, appOption),
    sourceDevices: list(info.sourceDevices, sourceDevice),
    outputs: list(info.outputs, device),
    mics: list(info.mics, device),
    virtualMic: text(info.virtualMic) ?? '',
    sourceNotice: text(info.sourceNotice) ?? '',
    outputNotice: text(info.outputNotice) ?? '',
    micNotice: text(info.micNotice) ?? '',
  };
}

export function pcChoices(value: unknown): Partial<PcChoices> {
  const known = fields(value);
  const choices: Partial<PcChoices> = {};
  const source = sourceChoice(known?.source);
  const outputId = text(known?.outputId);
  const micId = text(known?.micId);
  const micOutputId = text(known?.micOutputId);
  if (source) choices.source = source;
  if (outputId !== null) choices.outputId = outputId;
  if (micId !== null) choices.micId = micId;
  if (micOutputId !== null) choices.micOutputId = micOutputId;
  return choices;
}

function sharedState(value: unknown): SharedState | null {
  const shared = fields(value);
  const acceptorRole = role(shared?.acceptorRole);
  const latencyMs = latency(shared?.latencyMs);
  return acceptorRole && latencyMs !== null ? { acceptorRole, latencyMs } : null;
}

export function mediaSignal(value: unknown): MediaSignal | null {
  const signal = fields(value);
  if (signal?.kind === 'restart') return { kind: 'restart' };
  const session = signal?.session;
  if (!signal || !Number.isInteger(session)) return null;
  if (signal.kind === 'description') {
    const sdp = text(signal.sdp, 100_000);
    if (sdp === null || (signal.type !== 'offer' && signal.type !== 'answer')) return null;
    return { kind: 'description', session: session as number, type: signal.type, sdp };
  }
  const candidate = text(signal.candidate, 2000);
  if (signal.kind !== 'candidate' || candidate === null) return null;
  return {
    kind: 'candidate',
    session: session as number,
    candidate,
    sdpMid: text(signal.sdpMid),
    sdpMLineIndex: Number.isInteger(signal.sdpMLineIndex) ? (signal.sdpMLineIndex as number) : null,
  };
}

export function linkMessage(value: unknown): LinkMessage | null {
  const message = fields(value);
  switch (message?.t) {
    case 'ready':
    case 'refresh-apps':
    case 'bye':
      return { t: message.t };
    case 'shared':
    case 'set-shared': {
      const shared = sharedState(message.shared);
      return shared && { t: message.t, shared };
    }
    case 'info': {
      const info = pcInfo(message.info);
      return info && { t: 'info', info };
    }
    case 'choose':
      return { t: 'choose', choices: pcChoices(message.choices) };
    case 'signal': {
      const signal = mediaSignal(message.signal);
      return signal && { t: 'signal', signal };
    }
    default:
      return null;
  }
}
