import { app, ipcMain, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appIcon } from '../appIcon';
import { loadSettings, saveSettings, userDataPath } from '../settings';
import { mainWindow } from '../window';
import type { RoutingAction, RoutingOption, RoutingSettings, RoutingView } from '../../routing-types';
import { changeBoard, EMPTY_BOARD, helperCommands, makesLoop, relinkDevices, splitName, type PcAudio } from './board';
import { RoutingHelper, type HelperEvent } from './helper';

const JOURNAL = path.join(userDataPath, 'routing-originals.txt');
const SAVE_MS = 500;
/** Sliders send many changes. The helper gets them in steps. */
const SEND_MS = 40;

const INPUT_NOTES: Record<string, string> = {
  'not-running': 'Not running',
  disconnected: 'Disconnected',
  hidden: 'Windows does not let this sound be copied, so it plays on one output only',
  blocked: 'This app cannot be copied, so it plays on one output only',
  'own-output': "This app chooses its own output. Change it in the app's settings",
  'cannot-move': 'Windows did not let AudioLink change the output of this app',
  'in-use': 'In use by another program',
  'no-access': 'Allow microphone access for desktop apps in Windows Settings',
  error: 'Could not be opened',
};
const OUTPUT_NOTES: Record<string, string> = {
  'in-use': 'In use by another program',
  error: 'Could not be opened',
};

let board: RoutingSettings = EMPTY_BOARD;
let pc: PcAudio = { outputs: [], microphones: [], defaultOutput: '', apps: [] };
let known = false; // The helper has listed the devices.
let inputStates = new Map<string, string>();
let outputStates = new Map<string, string>();
const seenTogether = new Map<string, Set<string>>();
let icons = new Map<string, string>();
let pending = 0;
let error = '';
let shown = false;
let viewQueued = false;
let sendTimer: ReturnType<typeof setTimeout> | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

const helper = new RoutingHelper(JOURNAL, onEvent, (again) => {
  known = false;
  if (again) sendAll();
  else if (board.on || shown) error = 'Audio routing stopped working';
  changed();
});

const send = (channel: string, value: unknown): void => mainWindow?.webContents.send(`routing:${channel}`, value);
const notice = (text: string): void => send('notice', text);

function onEvent(event: HelperEvent): void {
  switch (event.event) {
    case 'levels':
      if (shown) send('levels', event);
      return;
    case 'devices':
      pc = { ...pc, outputs: event.outputs, microphones: event.microphones, defaultOutput: event.defaultOutput };
      known = true;
      relink();
      break;
    case 'apps':
      pc = { ...pc, apps: event.apps };
      void loadIcons();
      break;
    case 'state':
      inputStates = new Map(event.inputs.map(({ id, state }) => [id, state]));
      outputStates = new Map(event.outputs.map(({ id, state }) => [id, state]));
      break;
    case 'volume':
      board = changeBoard(board, { type: 'set-volume', input: event.input, output: event.device, volume: event.volume * 100 }, pc, '');
      save();
      break;
    case 'pending':
      pending = event.count;
      stopIfUnused();
      break;
  }
  changed();
}

/** Devices keep their cables, also when Windows gives them a new id. */
function relink(): void {
  const linked = relinkDevices(board, pc, seenTogether);
  for (const list of [pc.outputs, pc.microphones])
    for (const { id } of list) seenTogether.set(id, new Set([...(seenTogether.get(id) ?? []), ...list.map((other) => other.id)]));
  if (linked === board) return;
  board = linked;
  save();
  sendSoon();
}

async function loadIcons(): Promise<void> {
  const programs = new Set([...pc.apps.map((entry) => entry.path), ...board.inputs.filter(({ kind }) => kind === 'app').map(({ target }) => target)]);
  const missing = [...programs].filter((program) => !icons.has(program));
  if (missing.length === 0) return;
  const loaded = await Promise.all(missing.map(async (program) => [program, await appIcon(program)] as const));
  icons = new Map([...icons, ...loaded]);
  changed();
}

function view(): RoutingView {
  const option = (target: string, name: string): RoutingOption => ({ target, ...splitName(name), icon: '' });
  const added = (kind: 'app' | 'mic', target: string): boolean =>
    board.inputs.some((input) => input.kind === kind && input.target === target);
  return {
    on: board.on,
    error,
    inputs: board.inputs.map((input) => {
      const state = board.on ? (inputStates.get(input.id) ?? 'ok') : 'ok';
      const connected = board.cables.some((cable) => cable.input === input.id);
      let note = INPUT_NOTES[state] ?? '';
      if (input.released) note = 'Not connected, plays as before';
      else if (note === '' && !connected) note = input.kind === 'app' && board.on ? 'Not connected, so it is silent' : 'Not connected';
      return {
        ...input,
        icon: icons.get(input.target) ?? '',
        note,
        available: state !== 'not-running' && state !== 'disconnected',
        cannotMove: state === 'cannot-move',
      };
    }),
    outputs: board.outputs.map((output) => {
      const device = pc.outputs.find(({ id }) => id === output.id);
      const available = device !== undefined || !known;
      return {
        ...output,
        volume: Math.round((device?.volume ?? 1) * 100),
        muted: device?.muted ?? false,
        available,
        note: available ? (OUTPUT_NOTES[outputStates.get(output.id) ?? ''] ?? '') : 'Disconnected',
      };
    }),
    cables: board.cables,
    apps: pc.apps
      .filter((entry) => !added('app', entry.path))
      .sort((a, b) => Number(b.playing) - Number(a.playing) || a.name.localeCompare(b.name))
      .map((entry) => ({ target: entry.path, name: entry.name, detail: entry.playing ? 'Playing' : '', icon: icons.get(entry.path) ?? '' })),
    microphones: pc.microphones.filter(({ id }) => !added('mic', id)).map(({ id, name }) => option(id, name)),
    devices: pc.outputs.filter(({ id }) => !board.outputs.some((output) => output.id === id)).map(({ id, name }) => option(id, name)),
  };
}

/** Several events often arrive together, so send the view once. */
function changed(): void {
  if (viewQueued) return;
  viewQueued = true;
  setImmediate(() => {
    viewQueued = false;
    send('view', view());
  });
}

function save(): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveSettings({ routing: board }), SAVE_MS);
}

function sendAll(): void {
  helper.send([...helperCommands(board), `levels\t${shown ? 1 : 0}`]);
}

function sendSoon(): void {
  sendTimer ??= setTimeout(() => {
    sendTimer = undefined;
    sendAll();
  }, SEND_MS);
}

function startHelper(): void {
  if (helper.running) return;
  helper.start();
  sendAll();
}

/** The helper also stays while a closed app still has to get its settings back. */
function stopIfUnused(): void {
  if (shown || board.on || pending > 0) return;
  helper.stop();
  known = false;
}

/** The reason why this cable is not possible, or a warning about it. */
function checkCable(inputId: string, outputId: string): { refused?: string; warning?: string } {
  const input = board.inputs.find(({ id }) => id === inputId);
  const output = board.outputs.find(({ id }) => id === outputId);
  if (input?.kind !== 'mic' || !output) return {};
  // Names can be changed, so compare the sound cards.
  if (makesLoop(input, output)) return { refused: `${input.name} hears what ${output.name} plays, so this would make a loop` };
  if (board.warnedOfFeedback || /\bcable\b|virtual/i.test(output.detail)) return {};
  board = { ...board, warnedOfFeedback: true };
  return { warning: 'If you hear an echo or a whistle, use headphones or turn this cable down' };
}

function act(action: RoutingAction): void {
  if (action.type === 'open-volume-mixer') {
    void shell.openExternal('ms-settings:apps-volume');
    return;
  }
  if (action.type === 'set-output-volume' || action.type === 'set-output-muted') {
    const change = action.type === 'set-output-volume' ? { volume: Math.min(100, Math.max(0, action.volume)) / 100 } : { muted: action.muted };
    pc = { ...pc, outputs: pc.outputs.map((output) => (output.id === action.output ? { ...output, ...change } : output)) };
    helper.send([change.volume !== undefined ? `volume\t${action.output}\t${change.volume}` : `mute\t${action.output}\t${change.muted ? 1 : 0}`]);
    changed();
    return;
  }
  if (action.type === 'retry') {
    error = '';
    helper.forgive();
    startHelper();
    changed();
    return;
  }
  if (action.type === 'connect') {
    const { refused, warning } = checkCable(action.input, action.output);
    if (refused) return notice(refused);
    if (warning) notice(warning);
  }
  board = changeBoard(board, action, pc, randomUUID());
  if (board.on && !error) startHelper();
  save();
  sendSoon();
  changed();
}

export function registerRoutingIpc(): void {
  ipcMain.handle('routing:get-view', () => view());
  ipcMain.on('routing:act', (event, action: RoutingAction) => {
    if (event.sender === mainWindow?.webContents) act(action);
  });
  ipcMain.on('routing:show', (event, visible: boolean) => {
    if (event.sender !== mainWindow?.webContents || visible === shown) return;
    shown = visible;
    if (shown && !error) startHelper();
    sendAll();
    stopIfUnused();
  });

  // Quitting must not lose the last change, and must give the apps back.
  app.on('will-quit', () => {
    if (saveTimer) saveSettings({ routing: board });
    helper.stop();
  });
}

/** Continues routing from last time, and puts apps back that a crash left changed. */
export function startRouting(): void {
  if (process.platform !== 'win32') return;
  board = { ...EMPTY_BOARD, ...loadSettings().routing };
  const leftOver = fs.existsSync(JOURNAL) && fs.statSync(JOURNAL).size > 0;
  pending = leftOver ? 1 : 0;
  if (board.on || leftOver) startHelper();
}
