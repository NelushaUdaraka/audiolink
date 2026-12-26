import {
  app,
  ipcMain,
  MessageChannelMain,
  powerMonitor,
  shell,
  WebContentsView,
  type IpcMainEvent,
  type MessagePortMain,
  type Rectangle,
} from 'electron';
import os from 'node:os';
import path from 'node:path';
import { mainWindow } from '../window';
import { listAdapters } from './adapters';
import { listSourceDevices } from './captureHelper';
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

let page: WebContentsView | null = null;
let service: PcLinkService | null = null;
let source: SourceCapture | null = null;
let audioPort: MessagePortMain | null = null;
let capturing: SourceChoice | null = null;
let viewQueued = false;
let shown = false;

/**
 * PC Link has its own page inside the main window. The audio runs in that page,
 * so it stays loaded in the background while a link is active.
 */
function createPage(): void {
  if (page || !mainWindow) return;
  const created = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, '../preload/pclink.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // Audio must keep running while the page is hidden.
      backgroundThrottling: false,
      // Lets mediaSession.ts limit the delay after a stall.
      enableBlinkFeatures: 'RtcAudioJitterBufferMaxPackets',
    },
  });
  page = created;
  // The main page shows through, so both share one background.
  created.setBackgroundColor('#00000000');
  created.setVisible(false);
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.contentView.addChildView(created);
  mainWindow.once('closed', closePage);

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
    onSignal: (signal) => page?.webContents.send('pclink:signal', signal),
    onRefreshApps: () => void refreshSources(),
  });
  service.start();
  void refreshDevices();

  if (process.env.ELECTRON_RENDERER_URL) {
    void created.webContents.loadURL(`${process.env.ELECTRON_RENDERER_URL}/pclink.html`);
  } else {
    void created.webContents.loadFile(path.join(__dirname, '../renderer/pclink.html'));
  }
}

function closePage(): void {
  if (!page) return;
  const closing = page;
  closeAudioPort();
  service?.stop();
  service = null;
  source = null;
  page = null;
  mainWindow?.removeListener('closed', closePage);
  mainWindow?.contentView.removeChildView(closing);
  closing.webContents.close();
  tellMainWindow(false);
}

/** Connects in the background at start when the user turned that on. */
export function startPcLinkIfAutomatic(): void {
  const { autoConnect, lastPeerId } = loadPcLinkSettings();
  if (autoConnect && lastPeerId !== '') createPage();
}

/** Shows the page in the area that the main window keeps free for it. */
function showPage(area: Rectangle): void {
  createPage();
  page?.setBounds(area);
  if (shown) return;
  shown = true;
  page?.setVisible(true);
  page?.webContents.focus();
}

function hidePage(): void {
  if (shown) {
    shown = false;
    page?.setVisible(false);
  }
  closeIfUnused();
}

/** Without a link, a hidden page would only make this PC visible to others. */
function closeIfUnused(): void {
  if (!shown && !service?.active) closePage();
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
    if (!service || !page) return;
    updateCapture();
    page.webContents.send('pclink:view', service.view());
    tellMainWindow(service.connected);
    closeIfUnused();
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

async function refreshDevices(): Promise<void> {
  try {
    service?.report({ sourceDevices: await listSourceDevices() });
  } catch (err) {
    console.error('PC Link could not list devices:', err);
  }
}

async function refreshSources(): Promise<void> {
  void refreshDevices();
  try {
    service?.report({ apps: await listAppOptions() });
  } catch (err) {
    console.error('PC Link could not list apps:', err);
    service?.report({ sourceNotice: 'Open apps cannot be listed on this PC (PL-202).' });
  }
}

export function registerPcLinkIpc(): void {
  // The main window sends the free area while it shows PC Link, and null otherwise.
  ipcMain.on('place-pclink', (event, area: Rectangle | null) => {
    if (event.sender !== mainWindow?.webContents) return;
    if (!area) return hidePage();
    const zoom = event.sender.getZoomFactor();
    showPage({
      x: Math.round(area.x * zoom),
      y: Math.round(area.y * zoom),
      width: Math.round(area.width * zoom),
      height: Math.round(area.height * zoom),
    });
  });
  ipcMain.handle('pclink:get-view', () => service?.view());

  const on = <T extends unknown[]>(channel: string, handler: (pc: PcLinkService, ...args: T) => void): void => {
    ipcMain.on(`pclink:${channel}`, (event: IpcMainEvent, ...args) => {
      if (service && event.sender === page?.webContents) handler(service, ...(args as T));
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
    page?.webContents.postMessage(PCM_PORT_MESSAGE, null, [channel.port2]);
    changed();
  });
  on('open-vb-cable-page', () => void shell.openExternal(VB_CABLE_PAGE));
  on('back', () => {
    mainWindow?.webContents.focus();
    mainWindow?.webContents.send('pclink-back');
  });

  void app.whenReady().then(() => {
    powerMonitor.on('suspend', () => service?.suspend());
    powerMonitor.on('resume', () => service?.resume());
  });
}
