import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { WebSocket } from 'ws';
import { linkMessage, sentMessage } from '../src/main/pclink/messages.ts';
import { PcLinkService } from '../src/main/pclink/service.ts';
import type { MediaSignal, PcLinkSettings, PcLinkView } from '../src/pclink-types.ts';

const running: PcLinkService[] = [];
afterEach(() => {
  for (const pc of running.splice(0)) pc.stop();
  canAsk = true;
});

let canAsk = true;
let discoveryPort = 42000 + (process.pid % 2000);

function settings(id: string, extra: Partial<PcLinkSettings> = {}): PcLinkSettings {
  return {
    id, role: 'gaming', latencyMs: 40, connectAtStart: false, lastPeerId: '', adapter: '',
    discoveryPort, paired: [], source: { kind: 'all' }, outputId: '', micId: '', micOutputId: '', ...extra,
  };
}

interface TestPc {
  service: PcLinkService;
  settings: PcLinkSettings;
  signals: MediaSignal[];
  view: () => PcLinkView;
}

function startPc(name: string, own: PcLinkSettings): TestPc {
  const signals: MediaSignal[] = [];
  const service = new PcLinkService({
    name, version: 'test', settings: own, save: () => {},
    listAdapters: () => [{ name: 'lo', address: '127.0.0.1' }],
    onChange: () => {},
    onSignal: (signal) => signals.push(signal),
    onRefreshApps: () => {},
    canAsk: () => canAsk,
  });
  running.push(service);
  service.start();
  return { service, settings: own, signals, view: () => service.view() };
}

async function until(what: string, condition: () => boolean, timeout = 6000): Promise<void> {
  const end = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`Timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const listening = (pc: TestPc) => until('it listens', () => pc.view().selfPort > 0);
const address = (pc: TestPc) => `127.0.0.1:${pc.view().selfPort}`;

/** Two PCs, connected and paired. A called B. */
async function connectedPair(): Promise<[TestPc, TestPc]> {
  discoveryPort++;
  const a = startPc('STREAMPC', settings('a'));
  const b = startPc('GAMINGPC', settings('b'));
  await Promise.all([listening(a), listening(b)]);
  a.service.connectAddress(address(b));
  await until('B is asked', () => b.view().pairRequest === 'STREAMPC');
  assert.equal(a.view().phase, 'pairing');
  b.service.answerPairing(true);
  await until('both are connected', () => a.view().remote !== null && b.view().remote !== null);
  await until('roles agree', () => a.view().role === 'streaming');
  return [a, b];
}

test('pairs once, agrees on opposite roles and stores the same key', async () => {
  const [a, b] = await connectedPair();
  assert.equal(b.view().role, 'gaming');
  assert.equal(a.view().remoteName, 'GAMINGPC');
  assert.equal(a.settings.paired[0].key, b.settings.paired[0].key);
  assert.equal(Buffer.from(a.settings.paired[0].key, 'base64').length, 32);

  a.service.disconnect();
  await until('B is idle', () => b.view().phase === 'idle');
  a.service.connectAddress(address(b));
  await until('they reconnect without asking', () => b.view().phase === 'connected');
  assert.equal(b.view().pairRequest, null);
});

test('either PC changes settings on the PC that owns them', async () => {
  const [a, b] = await connectedPair();
  const game = { kind: 'app' as const, path: 'C:\\game.exe', title: 'Game' };
  a.service.choose({ source: game });
  b.service.choose({ outputId: 'headset', micId: 'usb' });
  await until('both see both changes', () =>
    [b.view().local, a.view().remote!].every((info) => info.source.kind === 'app') &&
    [a.view().local, b.view().remote!].every((info) => info.outputId === 'headset' && info.micId === 'usb'));
  assert.deepEqual(b.settings.source, game);

  const device = { kind: 'device', id: '{0.0.0.00000000}.{1}', label: 'Music (Virtual Audio)' } as const;
  b.service.report({ sourceDevices: [{ id: device.id, label: device.label, input: false }] });
  a.service.choose({ source: device });
  await until('the device is chosen', () => a.view().remote!.source.kind === 'device');
  assert.deepEqual(b.settings.source, device);
  assert.deepEqual(a.view().remote!.source, device);
  assert.deepEqual(a.view().remote!.sourceDevices, [{ id: device.id, label: device.label, input: false }]);
  assert.equal(a.settings.outputId, 'headset');
  a.service.choose({ micOutputId: 'cable' });
  await until('both see where the microphone plays', () =>
    b.view().local.micOutputId === 'cable' && a.view().remote!.micOutputId === 'cable');
  assert.equal(b.settings.micOutputId, 'cable');
  assert.equal(a.settings.micOutputId, '');

  a.service.setLatency(90);
  await until('latency agrees', () => a.view().latencyMs === 90 && b.view().latencyMs === 90);
  for (const pc of [a, b]) {
    const before = a.view().role;
    pc.service.swapRoles();
    await until('roles swap', () => a.view().role !== before && b.view().role === before);
  }

  const signal: MediaSignal = { kind: 'restart' };
  a.service.sendSignal(signal);
  await until('the signal arrives', () => b.signals.length === 1);
  assert.deepEqual(b.signals[0], signal);
});

test('declining leaves both PCs unpaired', async () => {
  discoveryPort++;
  const a = startPc('A', settings('a'));
  const b = startPc('B', settings('b'));
  await Promise.all([listening(a), listening(b)]);
  a.service.connectAddress(address(b));
  await until('B is asked', () => b.view().pairRequest !== null);
  b.service.answerPairing(false);
  await until('A is told', () => a.view().error?.code === 'PL-104');
  assert.equal(a.view().phase, 'idle');
  assert.equal(a.settings.paired.length + b.settings.paired.length, 0);
});

test('the question disappears when the caller gives up', async () => {
  discoveryPort++;
  const a = startPc('A', settings('a'));
  const b = startPc('B', settings('b'));
  await Promise.all([listening(a), listening(b)]);
  a.service.connectAddress(address(b));
  await until('B is asked', () => b.view().pairRequest !== null);
  a.service.disconnect();
  await until('B stops asking', () => b.view().pairRequest === null);
});

test('reconnects after the called PC restarts', async () => {
  const [a, b] = await connectedPair();
  b.service.stop();
  await until('A notices', () => a.view().phase === 'reconnecting');
  const again = startPc('GAMINGPC', b.settings);
  await until('they are connected', () => a.view().phase === 'connected' && again.view().phase === 'connected', 9000);
});

test('connects automatically after the calling PC restarts', async () => {
  const [a, b] = await connectedPair();
  a.service.stop();
  await until('B waits', () => b.view().phase === 'reconnecting');
  const again = startPc('STREAMPC', { ...a.settings, connectAtStart: true });
  await until('they are connected', () => again.view().phase === 'connected' && b.view().phase === 'connected');
});

test('stays reachable for the last PC after a disconnect', async () => {
  const [a, b] = await connectedPair();
  assert.equal(b.service.active, true);
  a.service.disconnect();
  await until('B is idle', () => b.view().phase === 'idle');
  assert.equal(b.service.active, false);
  b.service.saveSettings({ connectAtStart: true });
  assert.equal(b.service.active, true);
  a.service.stop();
  const again = startPc('STREAMPC', { ...a.settings, connectAtStart: true });
  await until('they are connected', () => again.view().phase === 'connected' && b.view().phase === 'connected');
  b.service.forget('a');
  assert.equal(b.service.active, false);
});

test('a PC that shows no PC Link page does not leave a new PC waiting', async () => {
  canAsk = false;
  discoveryPort++;
  const a = startPc('A', settings('a'));
  const b = startPc('B', settings('b'));
  await Promise.all([listening(a), listening(b)]);
  a.service.connectAddress(address(b));
  await until('A is told', () => a.view().error?.code === 'PL-102');
  assert.equal(b.view().pairRequest, null);
});

test('two automatic calls at the same time end in one link', async () => {
  const [a, b] = await connectedPair();
  a.service.stop();
  b.service.stop();
  const a2 = startPc('STREAMPC', { ...a.settings, connectAtStart: true });
  const b2 = startPc('GAMINGPC', { ...b.settings, connectAtStart: true });
  await until('they are connected', () => a2.view().phase === 'connected' && b2.view().phase === 'connected', 9000);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(a2.view().phase, 'connected');
  assert.equal(b2.view().phase, 'connected');
  assert.notEqual(a2.view().initiator, b2.view().initiator);
});

test('a wrong pairing key is refused on both sides', async () => {
  const [a, b] = await connectedPair();
  a.service.disconnect();
  await until('B is idle', () => b.view().phase === 'idle');
  a.settings.paired[0].key = Buffer.alloc(32).toString('base64');
  a.service.connectAddress(address(b));
  await until('A reports it', () => a.view().error?.code === 'PL-107');
  assert.notEqual(b.view().phase, 'connected');
});

test('a third PC and a stranger cannot disturb a link', async () => {
  const [a, b] = await connectedPair();
  const c = startPc('THIRD', settings('c'));
  await listening(c);
  c.service.connectAddress(address(b));
  await until('it is refused', () => c.view().error?.code === 'PL-105');

  const stranger = new WebSocket(`ws://${address(b)}`);
  await new Promise((resolve) => stranger.once('open', resolve));
  for (const data of ['not json', '{"t":"pair"}', '{"t":"bye"}', Buffer.alloc(40)]) stranger.send(data);
  await new Promise((resolve) => stranger.once('close', resolve));
  assert.equal(a.view().phase, 'connected');
  assert.equal(b.view().phase, 'connected');
});

test('PCs on the same network find each other', async () => {
  discoveryPort++;
  const a = startPc('A', settings('a'));
  const b = startPc('B', settings('b'));
  await until('both are listed', () => a.view().peers.length > 0 && b.view().peers.length > 0, 5000);
  assert.deepEqual(a.view().peers.map(({ id, name, paired }) => ({ id, name, paired })), [{ id: 'b', name: 'B', paired: false }]);
  a.service.connect('b');
  await until('B is asked', () => b.view().pairRequest === 'A');
});

test('older versions take a device for all audio', () => {
  const source = { kind: 'device', id: 'x', label: 'Speakers' } as const;
  const sent = sentMessage({ t: 'choose', choices: { source } }) as { choices: { source: { kind: string } } };
  assert.equal(sent.choices.source.kind, 'all');
  assert.deepEqual(linkMessage(sent), { t: 'choose', choices: { source } });
});
