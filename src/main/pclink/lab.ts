import { app, BrowserWindow, ipcMain, MessageChannelMain, shell, type MessagePortMain } from 'electron';
import os from 'node:os';
import path from 'node:path';
import { AppCapture, listOpenApps } from './captureHelper';
import { PCM_PORT_MESSAGE, type AudioSource, type NetworkAdapter } from '../../pclink-types';

/** Start AudioLink with this flag to open the PC Link test window instead. */
export const LAB_FLAG = '--pclink-lab';

function listAdapters(): NetworkAdapter[] {
  return Object.entries(os.networkInterfaces()).flatMap(([name, addresses]) =>
    (addresses ?? [])
      .filter((entry) => entry.family === 'IPv4' && !entry.internal)
      .map((entry) => ({ name, address: entry.address }))
  );
}

export function openLabWindow(): void {
  const window = new BrowserWindow({
    width: 760,
    height: 860,
    backgroundColor: '#1f1f1f',
    autoHideMenuBar: true,
    title: 'PC Link test',
    webPreferences: {
      preload: path.join(__dirname, '../preload/pclinkLab.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  let port: MessagePortMain | null = null;
  const capture = new AppCapture(
    (chunk) => port?.postMessage(chunk),
    (status) => {
      if (!window.isDestroyed()) window.webContents.send('pclink:capture-status', status);
    }
  );
  const stopCapture = (): void => {
    capture.stop();
    port?.close();
    port = null;
  };

  ipcMain.handle('pclink:info', () => ({ version: app.getVersion(), windows: os.release() }));
  ipcMain.handle('pclink:list-apps', () => listOpenApps());
  ipcMain.handle('pclink:list-adapters', () => listAdapters());
  ipcMain.handle('pclink:start-capture', (_e, source: AudioSource) => {
    stopCapture();
    const channel = new MessageChannelMain();
    port = channel.port1;
    window.webContents.postMessage(PCM_PORT_MESSAGE, null, [channel.port2]);
    capture.start(source);
  });
  ipcMain.handle('pclink:stop-capture', stopCapture);

  window.on('closed', stopCapture);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url === 'https://vb-audio.com/Cable/') void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/pclink-lab.html`);
  } else {
    void window.loadFile(path.join(__dirname, '../renderer/pclink-lab.html'));
  }
}
