// Turns on "Start with Windows" in the installed AudioLink, runs what Windows
// would run at sign-in, and checks where the window goes. Uninstalls AudioLink.
// Run it on Windows after test-app-update.ps1, which leaves AudioLink installed.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = 9333;
const RUN_KEY = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const dir = path.join(process.env.LOCALAPPDATA, 'Programs', 'AudioLink');
const exe = path.join(dir, 'AudioLink.exe');
const settingsFile = path.join(os.homedir(), '.audiolink', 'settings.json');

const powershell = (command) =>
  execFileSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).trim();

/** The command that Windows runs at sign-in, or '' when there is none. */
const startupCommand = () =>
  powershell(`if (Test-Path '${RUN_KEY}') { (Get-Item '${RUN_KEY}').GetValue('electron.app.AudioLink', '') }`);

async function until(what, check) {
  for (let i = 0; i < 40; i++) {
    const result = await check();
    if (result) return result;
    await sleep(500);
  }
  throw new Error(`Timed out: ${what}`);
}

const start = (args = []) => spawn(exe, args, { detached: true, stdio: 'ignore' }).unref();
const debug = `--remote-debugging-port=${PORT}`;

async function stop() {
  // PowerShell reports a failure when there is nothing to stop.
  powershell('Get-Process AudioLink -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0');
  await until('AudioLink ends', () => processes() === 0);
}

const processes = () => Number(powershell('@(Get-CimInstance Win32_Process -Filter "Name=\'AudioLink.exe\'" | Where-Object { $_.CommandLine -notmatch \'--type=\' }).Count'));

async function evaluate(page, expression) {
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const answer = new Promise((resolve) => { socket.onmessage = (e) => resolve(JSON.parse(e.data)); });
  socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  const { result, error } = await answer;
  socket.close();
  if (error || result.exceptionDetails) throw new Error(JSON.stringify(error ?? result.exceptionDetails));
  return result.result.value;
}

/** Runs code in the main page of AudioLink, once that has loaded. */
async function inPage(expression) {
  const page = await until('the page of AudioLink', async () => {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const found = pages.find((p) => p.type === 'page' && p.url.endsWith('/index.html'));
      return found && await evaluate(found, 'document.readyState') === 'complete' ? found : null;
    } catch { return null; }
  });
  return evaluate(page, expression);
}

/** 'visible', 'minimized' or 'hidden', as Windows sees the main window. */
const windowState = () => powershell(`
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class Win {
  delegate bool Each(IntPtr w, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr w, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
  public static string State() {
    string state = "none";
    EnumWindows((w, p) => {
      var title = new StringBuilder(99); GetWindowText(w, title, 99);
      var name = new StringBuilder(99); GetClassName(w, name, 99);
      if (title.ToString() != "AudioLink" || name.ToString() != "Chrome_WidgetWin_1") return true;
      state = !IsWindowVisible(w) ? "hidden" : IsIconic(w) ? "minimized" : "visible";
      return false;
    }, IntPtr.Zero);
    return state;
  }
}
'@
[Win]::State()`);

const toggle = (id) => inPage(`(async () => {
  document.getElementById('btn-settings').click();
  await new Promise((r) => setTimeout(r, 500));
  document.getElementById('${id}').click();
  await new Promise((r) => setTimeout(r, 1000));
  return document.getElementById('${id}').checked;
})()`);

/** Runs the command as Windows would, with a port for this test. */
async function signIn() {
  const command = startupCommand();
  spawn(`${command} ${debug}`, { shell: true, detached: true, stdio: 'ignore' }).unref();
  await inPage('document.readyState');
  await sleep(2000);
}

const changeSettings = (change) =>
  fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), ...change }));

await stop();
start([debug]);
assert.equal(await inPage("document.getElementById('btn-settings') !== null"), true);
assert.equal(startupCommand(), '', 'it is off at first');
assert.equal(await toggle('start-with-windows-toggle'), true);
console.log(`Windows runs: ${startupCommand()}`);
assert.equal(startupCommand(), `"${exe}" --startup`, 'the path must have quotes, because it can have spaces');

await stop();
await signIn();
assert.equal(windowState(), 'visible');
console.log('Without "Start minimized", the window opens');

assert.equal(await toggle('start-minimized-toggle'), true);
await stop();
await signIn();
assert.equal(windowState(), 'hidden');
console.log('With "Start minimized", the window stays in the tray');

start();
await until('the running window shows', () => windowState() === 'visible');
await until('the second copy ends', () => processes() === 1);
console.log('Opening AudioLink again shows the running window');

await stop();
changeSettings({ minimizeToTray: false });
await signIn();
assert.equal(windowState(), 'minimized');
start();
await until('the minimized window shows', () => windowState() === 'visible');
console.log('With "Close to tray" off, the window starts in the taskbar');

await stop();
start([debug]);
await inPage('document.readyState');
await sleep(2000);
assert.equal(windowState(), 'visible');
console.log('A start by the user is never minimized');

// Windows keeps the entry but marks it when the user turns it off in Task Manager.
const approved = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
powershell(`if (-not (Test-Path '${approved}')) { New-Item '${approved}' -Force | Out-Null }; Set-ItemProperty '${approved}' 'electron.app.AudioLink' ([byte[]](3,0,0,0,0,0,0,0,0,0,0,0)) -Type Binary`);
assert.equal(await inPage('window.electronAPI.getStartWithWindows()'), false);
assert.equal(await toggle('start-with-windows-toggle'), true);
console.log('A change in Task Manager shows in Settings, and Settings can turn it on again');

assert.equal(await toggle('start-with-windows-toggle'), false);
assert.equal(startupCommand(), '');
console.log('Turning it off removes it from Windows');

assert.equal(await toggle('start-with-windows-toggle'), true);
await stop();
execFileSync(path.join(dir, 'Uninstall AudioLink.exe'), ['/S']);
await until('the uninstaller ends', () => !fs.existsSync(exe));
await until('the entry is removed', () => startupCommand() === '');
console.log('Uninstalling removes it from Windows');
