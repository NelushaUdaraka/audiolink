// Types shared by the PC Link service (main), its preload and its window.

export type Role = 'gaming' | 'streaming';

export interface OpenApp {
  pid: number;
  title: string;
  /** Full path of the program, empty when Windows does not allow reading it. */
  path: string;
}

/** An app is remembered by program, because its process id changes each run. */
export type SourceChoice =
  | { kind: 'all' }
  | { kind: 'foreground' }
  | { kind: 'app'; path: string; title: string }
  | DeviceSource;

/** Everything that an output device plays, or what an input device hears. */
export interface DeviceSource {
  kind: 'device';
  id: string;
  /** Names the device while it is not connected. */
  label: string;
}

export type CaptureTarget =
  | { kind: 'all' }
  | { kind: 'foreground' }
  | { kind: 'app'; pid: number }
  | { kind: 'device'; id: string };

/** What happens to call audio that Windows hides from app capture; see call_audio.h. */
export type CallState = 'none' | 'sent' | 'muted' | 'shared' | 'app';

export type CaptureStatus =
  | { state: 'capturing'; title?: string }
  | { state: 'calls'; calls: CallState }
  /** The app has closed, or the device is not connected. */
  | { state: 'source-gone' }
  | { state: 'error'; message: string };

export interface AppOption {
  path: string;
  title: string;
  /** PNG data URL, or empty. */
  icon: string;
}

export interface DeviceOption {
  id: string;
  label: string;
}

/** A device whose sound can be sent. */
export interface SourceDevice extends DeviceOption {
  input: boolean;
}

/** What a PC tells the other one about itself. Each PC owns its own copy. */
export interface PcInfo {
  source: SourceChoice;
  outputId: string;
  micId: string;
  /** Where the Gaming PC plays the received microphone: a device id, 'off', or empty for VB-CABLE. */
  micOutputId: string;
  apps: AppOption[];
  /** Empty when that PC has a version that cannot send a device. */
  sourceDevices: SourceDevice[];
  outputs: DeviceOption[];
  mics: DeviceOption[];
  /** Name games should pick as their microphone, empty when they cannot hear it. */
  virtualMic: string;
  /** Short notice about the source, output or microphone; empty when fine. */
  sourceNotice: string;
  outputNotice: string;
  micNotice: string;
}

/** Choices that either PC may change on the PC that owns them. */
export type PcChoices = Pick<PcInfo, 'source' | 'outputId' | 'micId' | 'micOutputId'>;

/** Settings both PCs must agree on. The PC that accepted the link decides. */
export interface SharedState {
  acceptorRole: Role;
  latencyMs: number;
}

export const LATENCY_MIN = 10;
export const LATENCY_MAX = 150;
export const DEFAULT_DISCOVERY_PORT = 41235;
export const DEFAULT_LINK_PORT = 8766;

/** WebRTC messages. A new session number replaces the previous connection. */
export type MediaSignal =
  | { kind: 'description'; session: number; type: 'offer' | 'answer'; sdp: string }
  | { kind: 'candidate'; session: number; candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }
  | { kind: 'restart' };

export interface NetworkAdapter {
  name: string;
  address: string;
}

export interface Peer {
  id: string;
  name: string;
  address: string;
  port: number;
}

export interface PairedPc {
  id: string;
  name: string;
  /** Base64 key that both PCs hold. */
  key: string;
  address: string;
  port: number;
}

/** Saved under `pcLink` in the settings file. */
export interface PcLinkSettings extends PcChoices {
  id: string;
  role: Role;
  latencyMs: number;
  connectAtStart: boolean;
  lastPeerId: string;
  /** Adapter name, empty for automatic. */
  adapter: string;
  discoveryPort: number;
  paired: PairedPc[];
}

export interface LinkError {
  code: string;
  message: string;
}

export type Phase = 'idle' | 'connecting' | 'pairing' | 'connected' | 'reconnecting';

/** Everything the PC Link window needs to draw itself. */
export interface PcLinkView {
  phase: Phase;
  error: LinkError | null;
  /** Name of a PC that asks to connect for the first time. */
  pairRequest: string | null;
  selfName: string;
  selfAddress: string;
  selfPort: number;
  remoteName: string;
  remoteAddress: string;
  /** True on the PC that started the link. It also starts the audio connection. */
  initiator: boolean;
  role: Role;
  latencyMs: number;
  local: PcInfo;
  remote: PcInfo | null;
  peers: (Peer & { paired: boolean })[];
  connectAtStart: boolean;
  adapter: string;
  adapters: NetworkAdapter[];
  discoveryPort: number;
  paired: { id: string; name: string }[];
  version: string;
}

export type LocalReport = Partial<
  Pick<PcInfo, 'outputs' | 'mics' | 'virtualMic' | 'outputNotice' | 'micNotice'>
>;
export type LocalSettings = Partial<Pick<PcLinkSettings, 'connectAtStart' | 'adapter' | 'discoveryPort'>>;

export interface PcLinkAPI {
  getView: () => Promise<PcLinkView>;
  onView: (callback: (view: PcLinkView) => void) => void;
  onSignal: (callback: (signal: MediaSignal) => void) => void;
  sendSignal: (signal: MediaSignal) => void;
  connect: (peerId: string) => void;
  /** Accepts "address" or "address:port". */
  connectAddress: (address: string) => void;
  disconnect: () => void;
  answerPairing: (allow: boolean) => void;
  forget: (peerId: string) => void;
  dismissError: () => void;
  /** Changes a choice on whichever PC owns it. */
  choose: (choices: Partial<PcChoices>) => void;
  setLatency: (milliseconds: number) => void;
  swapRoles: () => void;
  saveSettings: (settings: LocalSettings) => void;
  refreshApps: () => void;
  report: (report: LocalReport) => void;
  /** Asks for captured audio; it arrives on a port posted as PCM_PORT_MESSAGE. */
  openAudioPort: () => void;
  openVbCablePage: () => void;
  back: () => void;
}

export const PCM_PORT_MESSAGE = 'pclink-pcm-port';
