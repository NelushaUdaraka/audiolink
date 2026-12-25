import {
  app,
  BrowserWindow,
  ipcMain,
  MessageChannelMain,
  powerMonitor,
  shell,
  type IpcMainEvent,
  type MessagePortMain,
} from 'electron';
import os from 'node:os';
import path from 'node:path';
import { loadSettings } from '../settings';
import { buildTray, isQuitting, mainWindow } from '../window';
import { listAdapters } from './adapters';
import { latency, pcChoices } from './messages';
import { PcLinkService } from './service';
import { loadPcLinkSettings, savePcLinkSettings } from './settings';
import { listAppOptions, SourceCapture } from './source';
import {
  PCM_PORT_MESSAGE,
  type LocalReport,
  type LocalSettings,
  type MediaSignal,
  type PcChoices,
  type SourceChoice,
} from '../../pclink-types';

const VB_CABLE_PAGE = 'https://vb-audio.com/Cable/';

let window: BrowserWindow | null = null;
let service: PcLinkService | null = null;
let source: SourceCapture | null = null;
let audioPort: MessagePortMain | null = null;
let capturing: SourceChoice | null = null;
let viewQueued = false;

export function openPcLink(): void {
  if (window) {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    return;
  }
  createPcLinkWindow();
}

/** Opens PC Link at start when the user turned on automatic connection. */
export function openPcLinkIfAutomatic(): void {
  const { autoConnect, lastPeerId } = loadPcLinkSettings();
  if (autoConnect && lastPeerId !== '') openPcLink();
}

function createPcLinkWindow(): void {
  const created = new BrowserWindow({
    width: 646,
    height: 468,
    minWidth: 646,
    minHeight: 468,
    frame: false,
    backgroundColor: '#1f1f1f',
    title: 'PC Link',
    icon: path.join(__dirname, '../../build/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/pclink.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // Audio must keep running while the window is hidden.
      backgroundThrottling: false,
    },
  });
  window = created;
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  source = new SourceCapture(
    (chunk) => audioPort?.postMessage(chunk),
    (sourceNotice) => service?.report({ sourceNotice })
  );
  service = new PcLinkService({
    name: os.hostname(),
    version: app.getVersion(),
    settings: loadPcLinkSettings(),
    save: savePcLinkSettings,
    listAdapters,
    onChange: changed,
    onSignal: (signal) => window?.webContents.send('pclink:signal', signal),
    onRefreshApps: () => void refreshApps(),
  });
  service.start();

  created.on('close', (event) => {
    if (isQuitting() || !service?.active || loadSettings().minimizeToTray === false) return;
    event.preventDefault();
    created.hide();
    buildTray();
  });
  created.on('closed', () => {
    closeAudioPort();
    service?.stop();
    service = null;
    source = null;
    window = null;
    tellMainWindow(false);
  });

  if (process.env.ELECTRON_RENDERER_URL) void created.loadURL(`${process.env.ELECTRON_RENDERER_URL}/pclink.html`);
  else void created.loadFile(path.join(__dirname, '../renderer/pclink.html'));
}

function tellMainWindow(connected: boolean): void {
  mainWindow?.webContents.send('pclink-connected', connected);
}

/** Several settings often change together, so send the view once. */
function changed(): void {
  if (viewQueued) return;
  viewQueued = true;
  setImmediate(() => {
    viewQueued = false;
    if (!service || !window) return;
    updateCapture();
    window.webContents.send('pclink:view', service.view());
    tellMainWindow(service.connected);
  });
}

/** Captures only while the other PC is connected and wants the audio. */
function updateCapture(): void {
  if (!service || !source) return;
  const wanted = service.connected && service.role === 'gaming' && audioPort ? service.source : null;
  if (wanted === capturing) return;
  capturing = wanted;
  if (wanted) source.start(wanted);
  else source.stop();
}

function closeAudioPort(): void {
  audioPort?.close();
  audioPort = null;
  capturing = null;
  source?.stop();
}

async function refreshApps(): Promise<void> {
  try {
    service?.report({ apps: await listAppOptions() });
  } catch (err) {
    console.error('PC Link could not list apps:', err);
    service?.report({ sourceNotice: 'Open apps cannot be listed on this PC (PL-202).' });
  }
}

export function registerPcLinkIpc(): void {
  ipcMain.handle('open-pclink', openPcLink);
  ipcMain.handle('pclink:get-view', () => service?.view());

  const on = <T extends unknown[]>(channel: string, handler: (pc: PcLinkService, ...args: T) => void): void => {
    ipcMain.on(`pclink:${channel}`, (event: IpcMainEvent, ...args) => {
      if (service && event.sender === window?.webContents) handler(service, ...(args as T));
    });
  };
  on('connect', (pc, id: string) => pc.connect(id));
  on('connect-address', (pc, address: string) => pc.connectAddress(address));
  on('disconnect', (pc) => pc.disconnect());
  on('answer-pairing', (pc, allow: boolean) => pc.answerPairing(allow));
  on('forget', (pc, id: string) => pc.forget(id));
  on('dismiss-error', (pc) => pc.dismissError());
  on('choose', (pc, choices: Partial<PcChoices>) => pc.choose(pcChoices(choices)));
  on('set-latency', (pc, value: number) => {
    const latencyMs = latency(value);
    if (latencyMs !== null) pc.setLatency(latencyMs);
  });
  on('swap-roles', (pc) => pc.swapRoles());
  on('save-settings', (pc, settings: LocalSettings) => pc.saveSettings(settings));
  on('refresh-apps', (pc) => pc.refreshApps());
  on('report', (pc, report: LocalReport) => pc.report(report));
  on('signal', (pc, signal: MediaSignal) => pc.sendSignal(signal));
  on('open-audio-port', () => {
    closeAudioPort();
    const channel = new MessageChannelMain();
    audioPort = channel.port1;
    audioPort.start();
    window?.webContents.postMessage(PCM_PORT_MESSAGE, null, [channel.port2]);
    changed();
  });
  on('open-vb-cable-page', () => void shell.openExternal(VB_CABLE_PAGE));
  on('minimize', () => window?.minimize());
  on('maximize', () => (window?.isMaximized() ? window.unmaximize() : window?.maximize()));
  on('close', () => window?.close());

  void app.whenReady().then(() => {
    powerMonitor.on('suspend', () => service?.suspend());
    powerMonitor.on('resume', () => service?.resume());
  });
}
