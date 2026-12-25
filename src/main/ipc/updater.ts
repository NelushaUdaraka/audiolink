import { app, dialog, ipcMain } from 'electron';
import { autoUpdater } from 'electron-updater';
import { mainWindow } from '../window';
import { loadSettings, saveSettings } from '../settings';

const FIRST_CHECK_MS = 5000;
/** AudioLink often runs in the tray for days, so look again now and then. */
const CHECK_AGAIN_MS = 6 * 60 * 60 * 1000;

let askedAbout = '';
let updating = false;

export function registerUpdateSettingsIpc(): void {
  ipcMain.handle('set-auto-update', (_e, enabled: boolean) => saveSettings({ autoUpdate: enabled }));
}

function check(): void {
  if (updating || loadSettings().autoUpdate === false) return;
  autoUpdater.checkForUpdates().catch((err) => {
    console.error('Update check failed:', err.message);
  });
}

/** Asks once for each version. The bar in the main window stays as a reminder. */
async function ask(version: string): Promise<void> {
  if (askedAbout === version) return;
  askedAbout = version;
  const { response } = await dialog.showMessageBox({
    type: 'info',
    title: 'AudioLink update',
    message: `AudioLink ${version} is available. Update now?`,
    detail: `You have version ${app.getVersion()}. AudioLink closes, updates and opens again. Any active stream stops during the update.`,
    buttons: ['Update now', 'Later'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response === 0) update();
}

/** Downloads the update. It installs by itself when the download is complete. */
function update(): void {
  if (updating) return;
  updating = true;
  autoUpdater.downloadUpdate().catch((err) => {
    updating = false;
    console.error('Update download failed:', err.message);
    dialog.showErrorBox(
      'AudioLink could not be updated',
      'The download failed. Check your internet connection, then press Update in AudioLink to try again.'
    );
  });
}

export function initAutoUpdater(): void {
  ipcMain.handle('install-update', update);
  if (!app.isPackaged) return;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    mainWindow?.webContents.send('update-checking');
  });

  autoUpdater.on('update-not-available', () => {
    mainWindow?.webContents.send('update-not-available');
  });

  autoUpdater.on('update-available', (info) => {
    mainWindow?.webContents.send('update-available', info.version);
    void ask(info.version);
  });

  autoUpdater.on('download-progress', (progress) => {
    mainWindow?.webContents.send('update-progress', Math.round(progress.percent));
  });

  autoUpdater.on('update-downloaded', (info) => {
    mainWindow?.webContents.send('update-downloaded', info.version);
    // Install without the setup wizard, then open AudioLink again.
    autoUpdater.quitAndInstall(true, true);
  });

  autoUpdater.on('error', (err) => {
    console.error('Auto-updater error:', err.message);
    // Keep the bar after a failed download, so the user can try again.
    if (!updating) mainWindow?.webContents.send('update-error', err.message);
  });

  setTimeout(check, FIRST_CHECK_MS);
  setInterval(check, CHECK_AGAIN_MS);
}
