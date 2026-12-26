import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeBoard, EMPTY_BOARD, helperCommands, makesLoop, relinkDevices, splitName, type PcAudio } from '../src/main/routing/board.ts';
import type { RoutingAction, RoutingSettings } from '../src/routing-types.ts';

const pc: PcAudio = {
  outputs: [
    { id: 'speakers', name: 'Speakers (Realtek Audio)', volume: 1, muted: false },
    { id: 'usb', name: 'Speakers (USB Audio)', volume: 1, muted: false },
  ],
  microphones: [{ id: 'mic', name: 'Microphone (USB Audio)' }],
  defaultOutput: 'speakers',
  apps: [
    { path: 'C:\\Spotify.exe', name: 'Spotify', playing: true, output: 'usb', volume: 0.6 },
    { path: 'C:\\Game.exe', name: 'Game', playing: false, output: '', volume: 1 },
  ],
};

/** The inputs get the ids "1", "2" and so on. */
function build(...actions: RoutingAction[]): RoutingSettings {
  return actions.reduce((board, action, index) => changeBoard(board, action, pc, String(index + 1)), EMPTY_BOARD);
}
const spotify: RoutingAction = { type: 'add-input', kind: 'app', target: 'C:\\Spotify.exe' };

test('a new app stays on its output with its volume', () => {
  const board = build(spotify);
  assert.deepEqual(board.cables, [{ input: '1', output: 'usb', volume: 60, muted: false }]);
  assert.equal(board.outputs[0].name, 'Speakers');
  assert.equal(board.on, true);
});

test('an app that is not playing starts on the default output', () => {
  assert.equal(build({ type: 'add-input', kind: 'app', target: 'C:\\Game.exe' }).cables[0].output, 'speakers');
});

test('a new microphone has no cables and does not start routing', () => {
  const board = build({ type: 'add-input', kind: 'mic', target: 'mic' });
  assert.deepEqual([board.cables, board.on], [[], false]);
});

test('an input is added once and connected once', () => {
  const board = build(spotify, spotify, { type: 'connect', input: '1', output: 'usb' });
  assert.deepEqual([board.inputs.length, board.cables.length], [1, 1]);
});

test('outputs get different colours', () => {
  const board = build({ type: 'add-output', id: 'speakers' }, { type: 'add-output', id: 'usb' });
  assert.deepEqual(board.outputs.map(({ color }) => color), [0, 1]);
});

test('an app that loses its output plays as before, but one without cables is silent', () => {
  const removed = build(spotify, { type: 'remove', id: 'usb' });
  assert.deepEqual(helperCommands(removed), ['apply']);
  const disconnected = build(spotify, { type: 'disconnect', input: '1', output: 'usb' });
  assert.deepEqual(helperCommands(disconnected), ['input\t1\tapp\tC:\\Spotify.exe', 'apply']);
});

test('stopping keeps the board but releases every app', () => {
  const board = build(spotify, { type: 'stop' });
  assert.equal(board.cables.length, 1);
  assert.deepEqual(helperCommands(board), ['apply']);
  assert.deepEqual(helperCommands(changeBoard(board, { type: 'start' }, pc, '')), [
    'input\t1\tapp\tC:\\Spotify.exe',
    'cable\t1\tusb\t0.6\t0',
    'apply',
  ]);
});

test('inputs move before another one or to the end', () => {
  const board = build(spotify, { type: 'add-input', kind: 'mic', target: 'mic' });
  const order = (action: RoutingAction): string[] => changeBoard(board, action, pc, '').inputs.map(({ id }) => id);
  assert.deepEqual(order({ type: 'move-input', input: '2', before: '1' }), ['2', '1']);
  assert.deepEqual(order({ type: 'move-input', input: '1', before: null }), ['2', '1']);
});

test('volumes stay between 0 and 100', () => {
  const board = build(spotify, { type: 'set-volume', input: '1', output: 'usb', volume: 140 });
  assert.equal(board.cables[0].volume, 100);
});

test('an unplugged output keeps its cables', () => {
  const board = build(spotify);
  const without = { ...pc, outputs: pc.outputs.slice(0, 1) };
  assert.equal(relinkDevices(board, without, new Map()), board);
});

test('a USB device in another port gets its cables back, also after a rename', () => {
  const board = build(spotify, { type: 'rename', id: 'usb', name: 'Desk' }, { type: 'add-input', kind: 'mic', target: 'mic' });
  const moved: PcAudio = {
    ...pc,
    outputs: [pc.outputs[0], { ...pc.outputs[1], id: 'usb2', name: 'Speakers (2- USB Audio)' }],
    microphones: [{ id: 'mic2', name: 'Microphone (2- USB Audio)' }],
  };
  const linked = relinkDevices(board, moved, new Map());
  assert.deepEqual([linked.outputs[0].id, linked.outputs[0].name, linked.cables[0].output], ['usb2', 'Desk', 'usb2']);
  assert.equal(linked.inputs[1].target, 'mic2');
});

test('a twin that was connected all along does not take over', () => {
  const board = build(spotify);
  const twin = { ...pc, outputs: [{ ...pc.outputs[1], id: 'twin', name: 'Speakers (2- USB Audio)' }] };
  assert.equal(relinkDevices(board, twin, new Map([['usb', new Set(['usb', 'twin'])]])), board);
});

test('names and loops', () => {
  assert.deepEqual(splitName('Headset Earphone (HyperX Virtual Surround Sound)'), { name: 'Headset Earphone', detail: 'HyperX Virtual Surround Sound' });
  assert.equal(makesLoop(splitName('CABLE Output (VB-Audio Virtual Cable)'), splitName('CABLE Input (VB-Audio Virtual Cable)')), true);
  assert.equal(makesLoop(splitName('Microphone (USB Audio)'), splitName('Speakers (USB Audio)')), false);
});
