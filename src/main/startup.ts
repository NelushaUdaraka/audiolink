import { app, ipcMain } from 'electron';
import { loadSettings } from './settings';

/** Tells a start by Windows apart from a start by the user. */
const STARTUP_ARG = '--startup';

/** Windows would start plain Electron, not AudioLink, when it runs from source. */
const supported = process.platform === 'win32' && app.isPackaged;

/**
 * Windows keeps this setting, not settings.json, because the user can also
 * change it in Task Manager. The result is null where it is not supported.
 */
function getStartWithWindows(): boolean | null {
  return supported ? app.getLoginItemSettings().executableWillLaunchAtLogin : null;
}

function setStartWithWindows(enabled: boolean): boolean | null {
  if (supported) app.setLoginItemSettings({ openAtLogin: enabled, args: [STARTUP_ARG] });
  return getStartWithWindows();
}

/** Only a start by Windows is minimized. A user who opens AudioLink wants to see it. */
export function shouldStartMinimized(): boolean {
  return process.argv.includes(STARTUP_ARG) && loadSettings().startMinimized === true;
}

export function registerStartupIpc(): void {
  ipcMain.handle('get-start-with-windows', getStartWithWindows);
  ipcMain.handle('set-start-with-windows', (_e, enabled: boolean) => setStartWithWindows(enabled));
}
