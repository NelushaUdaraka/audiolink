import { CABLE_COLORS, type RoutingAction, type RoutingCable, type RoutingSettings } from '../../routing-types.ts';

/** What the capture helper knows about this PC. */
export interface PcAudio {
  outputs: { id: string; name: string; volume: number; muted: boolean }[];
  microphones: { id: string; name: string }[];
  defaultOutput: string;
  apps: { path: string; name: string; playing: boolean; output: string; volume: number }[];
}

export const EMPTY_BOARD: RoutingSettings = { on: false, inputs: [], outputs: [], cables: [], warnedOfFeedback: false };

/** "Speakers (Realtek Audio)" is the device "Speakers" of the sound card "Realtek Audio". */
export function splitName(name: string): { name: string; detail: string } {
  const [, device, card] = /^(.+?) \((.+)\)$/.exec(name) ?? [];
  return device ? { name: device, detail: card } : { name, detail: '' };
}

/** True when the microphone hears this output, as with both ends of a virtual cable. */
export function makesLoop(microphone: { detail: string }, output: { detail: string }): boolean {
  return microphone.detail === output.detail && /\bcable\b/i.test(output.detail);
}

const has = (list: { id: string }[], id: string): boolean => list.some((entry) => entry.id === id);

function withOutput(board: RoutingSettings, id: string, pc: PcAudio): RoutingSettings {
  const device = pc.outputs.find((output) => output.id === id);
  if (!device || has(board.outputs, id)) return board;
  const used = board.outputs.map(({ color }) => color);
  const free = CABLE_COLORS.findIndex((_, color) => !used.includes(color));
  const color = free >= 0 ? free : board.outputs.length % CABLE_COLORS.length;
  return { ...board, outputs: [...board.outputs, { id, ...splitName(device.name), device: device.name, color }] };
}

function withCable(board: RoutingSettings, cable: RoutingCable): RoutingSettings {
  const { input, output } = cable;
  if (!has(board.inputs, input) || !has(board.outputs, output)) return board;
  if (board.cables.some((other) => other.input === input && other.output === output)) return board;
  return {
    ...board,
    on: true,
    inputs: board.inputs.map((entry) => (entry.id === input ? { ...entry, released: false } : entry)),
    cables: [...board.cables, cable],
  };
}

function addInput(board: RoutingSettings, kind: 'app' | 'mic', target: string, pc: PcAudio, newId: string): RoutingSettings {
  if (board.inputs.some((input) => input.kind === kind && input.target === target)) return board;
  const input = { id: newId, kind, target, collapsed: false, released: false };
  if (kind === 'mic') {
    const device = pc.microphones.find(({ id }) => id === target);
    return device ? { ...board, inputs: [...board.inputs, { ...input, ...splitName(device.name), device: device.name }] } : board;
  }
  const app = pc.apps.find(({ path }) => path === target);
  if (!app) return board;
  // A new app keeps playing where it plays now, as loud as it does now.
  const output = pc.outputs.some(({ id }) => id === app.output) ? app.output : pc.defaultOutput;
  const added = withOutput({ ...board, inputs: [...board.inputs, { ...input, name: app.name, detail: '', device: '' }] }, output, pc);
  return withCable(added, { input: newId, output, volume: Math.round(app.volume * 100), muted: false });
}

function remove(board: RoutingSettings, id: string): RoutingSettings {
  const cables = board.cables.filter((cable) => cable.input !== id && cable.output !== id);
  const lost = (input: string): boolean =>
    board.cables.some((cable) => cable.input === input && cable.output === id) && !cables.some((cable) => cable.input === input);
  return {
    ...board,
    inputs: board.inputs
      .filter((input) => input.id !== id)
      // Without its output, an app plays as before instead of going silent.
      .map((input) => (input.kind === 'app' && lost(input.id) ? { ...input, released: true } : input)),
    outputs: board.outputs.filter((output) => output.id !== id),
    cables,
  };
}

function moveInput(board: RoutingSettings, id: string, before: string | null): RoutingSettings {
  const moved = board.inputs.find((input) => input.id === id);
  if (!moved || before === id) return board;
  const inputs = board.inputs.filter((input) => input !== moved);
  const index = inputs.findIndex((input) => input.id === before);
  inputs.splice(index < 0 ? inputs.length : index, 0, moved);
  return { ...board, inputs };
}

/** The board after one action of the user. Actions that no longer fit change nothing. */
export function changeBoard(board: RoutingSettings, action: RoutingAction, pc: PcAudio, newId: string): RoutingSettings {
  const changeCables = (fits: (cable: RoutingCable) => boolean, change: Partial<RoutingCable>): RoutingSettings => ({
    ...board,
    cables: board.cables.map((cable) => (fits(cable) ? { ...cable, ...change } : cable)),
  });
  switch (action.type) {
    case 'start':
      return { ...board, on: true };
    case 'stop':
      return { ...board, on: false };
    case 'add-input':
      return addInput(board, action.kind, action.target, pc, newId);
    case 'add-output':
      return withOutput(board, action.id, pc);
    case 'connect':
      return withCable(board, { input: action.input, output: action.output, volume: 100, muted: false });
    case 'disconnect':
      return { ...board, cables: board.cables.filter(({ input, output }) => input !== action.input || output !== action.output) };
    case 'set-volume':
      return changeCables(
        ({ input, output }) => input === action.input && output === action.output,
        { volume: Math.min(100, Math.max(0, Math.round(action.volume))) }
      );
    case 'set-muted':
      return changeCables(({ input, output }) => input === action.input && output === action.output, { muted: action.muted });
    case 'mute-input':
      return changeCables(({ input }) => input === action.input, { muted: action.muted });
    case 'collapse':
      return { ...board, inputs: board.inputs.map((input) => (input.id === action.input ? { ...input, collapsed: action.collapsed } : input)) };
    case 'move-input':
      return moveInput(board, action.input, action.before);
    case 'rename': {
      const name = action.name.trim().slice(0, 60);
      if (name === '') return board;
      const rename = <T extends { id: string; name: string }>(list: T[]): T[] =>
        list.map((entry) => (entry.id === action.id ? { ...entry, name } : entry));
      return { ...board, inputs: rename(board.inputs), outputs: rename(board.outputs) };
    }
    case 'remove':
      return remove(board, action.id);
    case 'set-color':
      return { ...board, outputs: board.outputs.map((output) => (output.id === action.output ? { ...output, color: action.color } : output)) };
    default:
      return board;
  }
}

/** Windows numbers a USB device that moves to another port: "Speakers (2- USB Audio)". */
const plainName = (name: string): string => name.replace(/\((\d+- )/, '(');

/**
 * Finds devices that came back under a new id, such as a USB speaker in another
 * port, and gives them their cables again. `seenTogether` holds the ids that
 * were connected at the same time as a device, so a twin never replaces it.
 */
export function relinkDevices(board: RoutingSettings, pc: PcAudio, seenTogether: Map<string, Set<string>>): RoutingSettings {
  const find = (id: string, name: string, connected: { id: string; name: string }[], used: string[]): string => {
    if (name === '' || connected.some((device) => device.id === id)) return id;
    const twins = connected.filter(
      (device) => plainName(device.name) === plainName(name) && !used.includes(device.id) && !seenTogether.get(id)?.has(device.id)
    );
    return twins.length === 1 ? twins[0].id : id;
  };
  let next = board;
  for (const output of board.outputs) {
    const id = find(output.id, output.device, pc.outputs, next.outputs.map((other) => other.id));
    if (id === output.id) continue;
    next = {
      ...next,
      outputs: next.outputs.map((other) => (other.id === output.id ? { ...other, id } : other)),
      cables: next.cables.map((cable) => (cable.output === output.id ? { ...cable, output: id } : cable)),
    };
  }
  for (const input of board.inputs) {
    if (input.kind !== 'mic') continue;
    const target = find(input.target, input.device, pc.microphones, next.inputs.map((other) => other.target));
    if (target !== input.target) next = { ...next, inputs: next.inputs.map((other) => (other.id === input.id ? { ...other, target } : other)) };
  }
  return next;
}

/** The commands that make the capture helper do what the board shows. */
export function helperCommands(board: RoutingSettings): string[] {
  if (!board.on) return ['apply'];
  const inputs = board.inputs.filter(({ released, target }) => !released && !/[\t\r\n]/.test(target));
  return [
    ...inputs.map(({ id, kind, target }) => `input\t${id}\t${kind}\t${target}`),
    ...board.cables
      .filter(({ input }) => has(inputs, input))
      .map(({ input, output, volume, muted }) => `cable\t${input}\t${output}\t${volume / 100}\t${muted ? 1 : 0}`),
    'apply',
  ];
}
