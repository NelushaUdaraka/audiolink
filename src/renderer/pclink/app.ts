import '../styles/base.css';
import './app.css';
import { AudioEngine, type EngineStatus } from './audioEngine';
import { Dropdown, type DropdownOption } from './dropdown';
import { appIcon, micIcon, networkIcon, pcIcon, roleIcons, speakerIcon } from './icons';
import { isVirtual, MIC_OUTPUT_OFF, micOutput } from './micOutput';
import { addLatency, drawLatencyChart, latencyLevel, latencySummary, redrawLatencyChart } from '../latencyChart';
import type { DeviceOption, PcInfo, PcLinkAPI, PcLinkView, SourceChoice } from '../../pclink-types';

const api = (window as unknown as { pcLink: PcLinkAPI }).pcLink;
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

let view: PcLinkView;
let status: EngineStatus = { audioConnected: false, failing: false, stats: null };
let settingsOpen = false;

// ─── Theme ────────────────────────────────────────────────────────────────────

// The main page saves the theme here, and other pages hear about each change.
const applyTheme = (): void => {
  document.body.classList.toggle('theme-light', localStorage.getItem('theme') === 'light');
};
window.addEventListener('storage', applyTheme);
applyTheme();

// ─── Dropdowns ────────────────────────────────────────────────────────────────

const output = new Dropdown($('output'), speakerIcon, (outputId) => api.choose({ outputId }));
const mic = new Dropdown($('mic'), micIcon, (micId) => api.choose({ micId }));
const micOut = new Dropdown($('mic-output'), speakerIcon, (micOutputId) => api.choose({ micOutputId }));
const source = new Dropdown(
  $('source'),
  appIcon,
  (value) => api.choose({ source: JSON.parse(value) as SourceChoice }),
  () => api.refreshApps()
);
const adapter = new Dropdown($('adapter'), networkIcon, (name) => api.saveSettings({ adapter: name }));

const ALL: SourceChoice = { kind: 'all' };
const FOREGROUND: SourceChoice = { kind: 'foreground' };

function showSource(info: PcInfo | null, disabled: boolean): void {
  const app = (path: string, title: string): string => JSON.stringify({ kind: 'app', path, title });
  const device = (id: string, label: string): string => JSON.stringify({ kind: 'device', id, label });
  const devices = (input: boolean): DropdownOption[] =>
    (info?.sourceDevices ?? [])
      .filter((entry) => entry.input === input)
      .map(({ id, label }) => ({
        value: device(id, label),
        label,
        icon: input ? micIcon : speakerIcon,
        group: input ? 'Input devices' : 'Output devices',
      }));
  const options: DropdownOption[] = [
    { value: JSON.stringify(ALL), label: 'All audio' },
    { value: JSON.stringify(FOREGROUND), label: 'Foreground app' },
    ...(info?.apps ?? []).map(({ path, title, icon }) => ({
      value: app(path, title),
      label: title,
      image: icon,
      group: 'Apps',
    })),
    ...devices(false),
    ...devices(true),
  ];
  const chosen = info?.source ?? ALL;
  if (chosen.kind === 'app') source.update(options, app(chosen.path, chosen.title), chosen.title, disabled);
  else if (chosen.kind === 'device') {
    // Windows lets people rename a device, but its id stays.
    const label = info?.sourceDevices.find(({ id }) => id === chosen.id)?.label ?? chosen.label;
    source.update(options, device(chosen.id, label), label, disabled);
  }
  else source.update(options, JSON.stringify(chosen), '', disabled);
}

function showDevice(dropdown: Dropdown, devices: DeviceOption[], id: string, disabled: boolean): void {
  const options = devices.map((device) => ({ value: device.id, label: device.label }));
  dropdown.update(options, id, options.length === 0 ? 'No devices' : 'Default device', disabled);
}

/** Games only offer microphones, so the notes say which one, or what is missing. */
function showMicOutput(gaming: PcInfo | null, disabled: boolean): void {
  const outputs = gaming?.outputs ?? [];
  const device = gaming && micOutput(gaming);
  const missing = !device && outputs.length > 0 && gaming?.micOutputId !== '' && gaming?.micOutputId !== MIC_OUTPUT_OFF;
  micOut.update(
    outputs.length === 0
      ? []
      : [{ value: MIC_OUTPUT_OFF, label: 'Off' }, ...outputs.map(({ id, label }) => ({ value: id, label }))],
    device?.id ?? (missing ? gaming!.micOutputId : MIC_OUTPUT_OFF),
    missing ? 'Device not found' : 'No devices',
    disabled
  );
  const gameMic = gaming?.virtualMic ?? '';
  text('game-mic', gameMic && `Mic in apps: ${gameMic.replace(/ \(.*/, '')}`);
  $('game-mic').title = gameMic;
  $('btn-virtual-mic').hidden =
    outputs.length === 0 || (device ? isVirtual(device.label) : outputs.some(({ label }) => isVirtual(label)));
}

// ─── Drawing ──────────────────────────────────────────────────────────────────

function text(id: string, value: string): void {
  const element = $(id);
  // Unchanged text is left alone, so screen readers do not repeat it.
  if (element.textContent !== value) element.textContent = value;
}

function bars(): number {
  if (view.phase !== 'connected' || !status.audioConnected) return 0;
  if (!status.stats) return 4;
  const { pingMs, lossPercent } = status.stats;
  if (lossPercent > 5 || pingMs > 100) return 1;
  if (lossPercent > 2 || pingMs > 50) return 2;
  if (lossPercent > 0.5 || pingMs > 20) return 3;
  return 4;
}

function showStatus(): void {
  const { phase, remoteName } = view;
  const titles = {
    idle: 'Not connected',
    connecting: 'Connecting',
    pairing: 'Waiting for approval',
    connected: 'Connected',
    reconnecting: 'Reconnecting',
  };
  const details = {
    idle: 'Choose a PC on your network',
    connecting: 'Contacting the other PC',
    pairing: 'Press Allow on the other PC',
    connected: status.audioConnected
      ? 'Ready to send or receive audio'
      : status.failing
        ? 'Audio cannot connect. Check the network adapter in Settings on both PCs (PL-203).'
        : 'Starting audio',
    reconnecting: remoteName ? `Waiting for ${remoteName}` : 'Waiting for the other PC',
  };
  text('status-title', titles[phase]);
  text('status-detail', details[phase]);
  const connection = $<HTMLButtonElement>('btn-connection');
  connection.hidden = phase === 'idle';
  text('btn-connection', phase === 'connected' ? 'Disconnect' : 'Cancel');

  const signal = $('signal');
  signal.dataset.bars = String(bars());
  signal.classList.toggle('busy', phase !== 'idle' && !(phase === 'connected' && status.audioConnected));
}

const latencyHistory: number[] = [];
let lastStats: EngineStatus['stats'] = null;

function showStats(): void {
  const { stats } = status;
  if (view.phase !== 'connected') latencyHistory.length = 0;
  else if (stats && stats !== lastStats) addLatency(latencyHistory, Math.round(stats.bufferMs + stats.pingMs / 2));
  lastStats = stats;

  const latency = stats ? latencyHistory.at(-1) : undefined;
  text('latency-now', latency === undefined ? '—' : `${latency} ms`);
  $('latency-now').dataset.level = latency === undefined ? '' : latencyLevel(latency);
  text('ping-now', !stats ? '—' : stats.pingMs < 1 ? 'under 1 ms' : `${Math.round(stats.pingMs)} ms`);
  text('loss-now', stats ? `${stats.lossPercent.toFixed(1)}%` : '—');
  text('latency-summary', latencyHistory.length > 0 ? latencySummary(latencyHistory) : '');
  drawChart();
}

function drawChart(): void {
  drawLatencyChart($<HTMLCanvasElement>('latency-canvas'), latencyHistory);
}

function showLink(): void {
  const { role, local, remote } = view;
  const locked = view.phase !== 'connected';
  const gaming = role === 'gaming' ? local : remote;
  const streaming = role === 'gaming' ? remote : local;

  text('self-name', view.selfName);
  text('remote-name', view.remoteName);
  $('self-icon').innerHTML = roleIcons[role];
  $('remote-icon').innerHTML = roleIcons[role === 'gaming' ? 'streaming' : 'gaming'];
  $<HTMLButtonElement>('btn-swap').disabled = locked;

  // This PC is always on the left, so its controls are too.
  document.querySelectorAll<HTMLElement>('.end').forEach((end) => {
    const own = end.dataset.owner === role;
    end.style.gridColumn = own ? '1' : '3';
    end.classList.toggle('on-right', !own);
  });
  const [appArrow, micArrow] = document.querySelectorAll('.arrow');
  appArrow.classList.toggle('left', role === 'streaming');
  micArrow.classList.toggle('left', role === 'gaming');

  showDevice(output, streaming?.outputs ?? [], streaming?.outputId ?? '', locked);
  showDevice(mic, streaming?.mics ?? [], streaming?.micId ?? '', locked);
  showSource(gaming, locked);
  text('output-notice', streaming?.outputNotice ?? '');
  text('mic-notice', streaming?.micNotice ?? '');
  text('source-notice', gaming?.sourceNotice ?? '');
  for (const id of ['output-notice', 'mic-notice', 'source-notice']) $(id).title = $(id).textContent ?? '';

  showMicOutput(gaming, locked);
  text(
    'cable-where',
    role === 'gaming'
      ? 'Games can only listen to a microphone device. VB-CABLE adds one to this PC.'
      : `Games can only listen to a microphone device. VB-CABLE adds one to ${view.remoteName}.`
  );
}

function pcRow(name: string, detail: string, action: string, label: string, onClick: () => void): HTMLLIElement {
  const row = document.createElement('li');
  const icon = document.createElement('span');
  icon.className = 'pc-icon';
  icon.innerHTML = pcIcon;
  const pc = document.createElement('div');
  pc.className = 'pc';
  const title = document.createElement('h2');
  title.textContent = name;
  pc.append(title);
  if (detail) {
    const line = document.createElement('p');
    line.textContent = detail;
    pc.append(line);
  }
  const button = document.createElement('button');
  button.className = 'button';
  button.textContent = action;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', onClick);
  row.append(icon, pc, button);
  return row;
}

/** Rebuilds a list only when its data changed, so it keeps keyboard focus. */
function showList(id: string, data: unknown, rows: () => HTMLLIElement[]): void {
  const list = $(id);
  const key = JSON.stringify(data);
  if (list.dataset.key === key) return;
  list.dataset.key = key;
  list.replaceChildren(...rows());
}

function showFind(): void {
  showList('peers', view.peers, () =>
    view.peers.map(({ id, name, address, paired }) =>
      pcRow(name, paired ? `${address}, paired` : address, 'Connect', `Connect to ${name}`, () => api.connect(id))
    )
  );
  $('searching').hidden = view.peers.length > 0;
  $<HTMLInputElement>('auto-connect').checked = view.connectAtStart;
}

function showSettings(): void {
  adapter.update(
    [
      { value: '', label: 'Automatic' },
      ...view.adapters.map(({ name, address }) => ({ value: name, label: `${name} (${address})` })),
    ],
    view.adapter,
    `${view.adapter} (not connected)`,
    false
  );
  const latency = $<HTMLInputElement>('latency');
  if (document.activeElement !== latency) latency.value = String(view.latencyMs);
  text('latency-value', `${latency.value} ms`);
  const port = $<HTMLInputElement>('discovery-port');
  if (document.activeElement !== port) port.value = String(view.discoveryPort);
  text('self-address', view.selfAddress ? `${view.selfAddress}:${view.selfPort}` : 'not connected');
  showList('paired', view.paired, () =>
    view.paired.map(({ id, name }) => pcRow(name, '', 'Remove', `Remove ${name}`, () => api.forget(id)))
  );
  if (view.paired.length === 0) $('paired').textContent = 'No paired PCs yet';
  text('version', `AudioLink ${view.version}`);
}

function showPairRequest(): void {
  const dialog = $<HTMLDialogElement>('pair-dialog');
  if (view.pairRequest !== null) {
    text('pair-title', `Allow ${view.pairRequest} to connect?`);
    if (!dialog.open) dialog.showModal();
  } else if (dialog.open) {
    dialog.close();
  }
}

function draw(): void {
  const linked = view.phase === 'connected' || view.phase === 'reconnecting';
  $('view-settings').hidden = !settingsOpen;
  $('view-link').hidden = settingsOpen || !linked;
  $('view-stats').hidden = settingsOpen || view.phase !== 'connected';
  $('view-find').hidden = settingsOpen || linked;
  $('btn-settings').setAttribute('aria-pressed', String(settingsOpen));
  $('notice').hidden = view.error === null;
  text('notice-text', view.error ? `${view.error.message} (${view.error.code})` : '');
  showStatus();
  showStats();
  showLink();
  showFind();
  showSettings();
  showPairRequest();
}

// ─── Actions ──────────────────────────────────────────────────────────────────

const click = (id: string, action: () => void): void => $(id).addEventListener('click', action);

click('btn-back', api.back);
click('btn-connection', api.disconnect);
click('btn-dismiss', api.dismissError);
click('btn-swap', api.swapRoles);
click('btn-allow', () => api.answerPairing(true));
click('btn-decline', () => api.answerPairing(false));
click('btn-vb-cable', api.openVbCablePage);
click('btn-get-cable', api.openVbCablePage);
click('btn-virtual-mic', () => $<HTMLDialogElement>('cable-dialog').showModal());
click('btn-close-cable', () => $<HTMLDialogElement>('cable-dialog').close());
function showSettingsPage(open: boolean): void {
  settingsOpen = open;
  draw();
}
click('btn-settings', () => showSettingsPage(!settingsOpen));
click('btn-done', () => showSettingsPage(false));
// Escape closes the question, so the other PC needs an answer too.
$('pair-dialog').addEventListener('cancel', () => api.answerPairing(false));
$('manual').addEventListener('submit', (event) => {
  event.preventDefault();
  api.connectAddress($<HTMLInputElement>('address').value);
});
$('auto-connect').addEventListener('change', () =>
  api.saveSettings({ connectAtStart: $<HTMLInputElement>('auto-connect').checked })
);
$('latency').addEventListener('input', () => text('latency-value', `${$<HTMLInputElement>('latency').value} ms`));
$('latency').addEventListener('change', () => api.setLatency(Number($<HTMLInputElement>('latency').value)));
$('discovery-port').addEventListener('change', () => {
  const input = $<HTMLInputElement>('discovery-port');
  const port = Number(input.value);
  if (input.validity.valid && Number.isInteger(port) && port > 0) api.saveSettings({ discoveryPort: port });
  else input.value = String(view.discoveryPort);
});

// ─── Start ────────────────────────────────────────────────────────────────────

redrawLatencyChart($('latency-canvas'), drawChart);

const engine = new AudioEngine(api, (next) => {
  status = next;
  if (view) draw();
});

function show(next: PcLinkView): void {
  view = next;
  engine.update(view);
  draw();
}

api.onView(show);
void (async () => {
  show(await api.getView());
  await engine.refreshDevices();
})();
