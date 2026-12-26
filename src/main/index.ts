import { app, BrowserWindow, globalShortcut } from 'electron';
import path from 'node:path';
import { userDataPath } from './settings';
import { createWindow, setForceQuit, showMainWindow } from './window';
import { registerStartupIpc, shouldStartMinimized } from './startup';
import { registerWindowIpc } from './ipc/window';
import { registerSignalingIpc, getWss } from './ipc/signaling';
import { registerDiscoveryIpc } from './ipc/discovery';
import { initAutoUpdater, registerUpdateSettingsIpc } from './ipc/updater';
import { registerHotkeysIpc } from './ipc/hotkeys';
import { startPcLinkIfAutomatic, registerPcLinkIpc } from './pclink/page';
import { registerRoutingIpc, startRouting } from './routing/routing';

// ─── Redirect Chromium cache to writable app-local dir ───────────────────────
// Fixes "Unable to move the cache: Access is denied" on managed machines.
// Must be called BEFORE app is ready.
app.setPath('userData', userDataPath);
app.commandLine.appendSwitch('disk-cache-dir', path.join(userDataPath, 'cache'));

// WebRTC may otherwise hide local addresses, and PC Link needs them to keep its
// traffic on one network adapter.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

// ─── Register IPC handlers ───────────────────────────────────────────────────
// Handlers close over mainWindow via lazy reference — safe to register early.
registerWindowIpc();
registerSignalingIpc();
registerDiscoveryIpc();
registerUpdateSettingsIpc();
registerStartupIpc();
registerHotkeysIpc();
registerPcLinkIpc();
registerRoutingIpc();

// ─── App lifecycle ────────────────────────────────────────────────────────────
// AudioLink may already run in the tray, for example after Windows started it.
// Opening it again then shows that window. Two copies would share ports and devices.
// A development copy may run beside the installed one.
const isFirstCopy = !app.isPackaged || app.requestSingleInstanceLock();
if (!isFirstCopy) app.exit();
app.on('second-instance', showMainWindow);

app.whenReady().then(() => {
  if (!isFirstCopy) return;
  createWindow(shouldStartMinimized());
  startPcLinkIfAutomatic();
  startRouting();
  initAutoUpdater();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Signal windows that a real quit is in progress so the close handler
// does not intercept and hide the window into the tray.
app.on('before-quit', () => {
  globalShortcut.unregisterAll();
  setForceQuit(true);
});

app.on('window-all-closed', () => {
  const wss = getWss();
  if (wss) wss.close();
  if (process.platform !== 'darwin') app.quit();
});
