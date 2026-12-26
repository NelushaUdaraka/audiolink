import './styles/base.css';
import './styles/components.css';
import './styles/views.css';
import iconUrl from '../../build/icon.png';
import { api, $, showView, showToast, setHero, syncSliderFill, createIcon, createDeviceRow } from './utils';
import type { BlacklistEntry, HotkeySettings, UpdateCheck } from '../types';
import { initServer, stopServer, getIsServerRunning, getServerListenerCount, setServerStateCallback, setBlacklistChangedCallback } from './server';
import { initBroadcast, stopBroadcast, getIsBroadcastRunning, getBroadcastListenerCount, setBroadcastStateCallback, setBcBlacklistChangedCallback } from './broadcast';
import { getIsClientConnected, getClientSummary, setClientStateCallback, openClient, startDiscoverySession, stopDiscoverySession, toggleMute, adjustVolume, disconnectClient } from './client';
import { getRoutingSummary, initRouting, stopRouting } from './routing';

// ─── Titlebar icon ────────────────────────────────────────────────────────────
($('titlebar-icon') as HTMLImageElement).src = iconUrl;

// ─── Window controls ──────────────────────────────────────────────────────────
$('btn-minimize').addEventListener('click', () => api.minimize());
$('btn-maximize').addEventListener('click', () => api.maximize());
$('btn-close').addEventListener('click', () => api.close());

// ─── Theme ────────────────────────────────────────────────────────────────────
type Theme = 'dark' | 'light';

function applyTheme(theme: Theme): void {
  document.body.classList.toggle('theme-light', theme === 'light');
  $('theme-dark-btn').setAttribute('aria-pressed', String(theme === 'dark'));
  $('theme-light-btn').setAttribute('aria-pressed', String(theme === 'light'));
  localStorage.setItem('theme', theme);
}

// ─── Range sliders: keep the filled track in sync while dragging ─────────────
document.querySelectorAll<HTMLInputElement>('input.slider').forEach((slider) => {
  syncSliderFill(slider);
  slider.addEventListener('input', () => syncSliderFill(slider));
});

// Apply instantly from localStorage to avoid flash
applyTheme((localStorage.getItem('theme') as Theme | null) ?? 'dark');

// Sync authoritative value from settings on first load
api.getSettings().then(async (settings) => {
  if (settings.theme) applyTheme(settings.theme);
  // Default to true when the key has never been saved
  $<HTMLInputElement>('minimize-to-tray-toggle').checked = settings.minimizeToTray !== false;
  $<HTMLInputElement>('start-minimized-toggle').checked = settings.startMinimized === true;

  if (settings.windowOpacity !== undefined) {
    const pct = Math.round(settings.windowOpacity * 100);
    $<HTMLInputElement>('opacity-slider').value = String(pct);
    $<HTMLSpanElement>('opacity-value').textContent = `${pct}%`;
    syncSliderFill($<HTMLInputElement>('opacity-slider'));
  }

  if (settings.hotkeys) {
    const hk = settings.hotkeys;
    showHotkeys(hk);
    await api.registerHotkeys(hk);
  }
});

async function setTheme(theme: Theme): Promise<void> {
  applyTheme(theme);
  await api.saveSettings({ theme });
}

$('btn-theme').addEventListener('click', () => {
  const next: Theme = document.body.classList.contains('theme-light') ? 'dark' : 'light';
  setTheme(next);
});

$('theme-dark-btn').addEventListener('click', () => setTheme('dark'));
$('theme-light-btn').addEventListener('click', () => setTheme('light'));

// ─── Window opacity ───────────────────────────────────────────────────────────
$<HTMLInputElement>('opacity-slider').addEventListener('input', () => {
  const pct = parseInt($<HTMLInputElement>('opacity-slider').value, 10);
  $<HTMLSpanElement>('opacity-value').textContent = `${pct}%`;
  api.setWindowOpacity(pct / 100);
});

$<HTMLInputElement>('opacity-slider').addEventListener('change', () => {
  const pct = parseInt($<HTMLInputElement>('opacity-slider').value, 10);
  api.saveSettings({ windowOpacity: pct / 100 });
});

// ─── Minimize-to-tray toggle ──────────────────────────────────────────────────
$<HTMLInputElement>('minimize-to-tray-toggle').addEventListener('change', async (e) => {
  const enabled = (e.target as HTMLInputElement).checked;
  await api.saveSettings({ minimizeToTray: enabled });
  await api.setMinimizeToTray(enabled);
});

// ─── Startup toggles ──────────────────────────────────────────────────────────
function showStartWithWindows(enabled: boolean | null): void {
  const toggle = $<HTMLInputElement>('start-with-windows-toggle');
  toggle.checked = enabled === true;
  toggle.disabled = enabled === null;
  if (enabled === null) $('start-with-windows-note').textContent = 'Only the installed app can start with Windows';
  // It changes only how AudioLink opens when Windows starts it.
  $<HTMLInputElement>('start-minimized-toggle').disabled = !enabled;
}

$<HTMLInputElement>('start-with-windows-toggle').addEventListener('change', async (e) => {
  const wanted = (e.target as HTMLInputElement).checked;
  const enabled = await api.setStartWithWindows(wanted);
  showStartWithWindows(enabled);
  if (enabled !== wanted) showToast('Windows did not save this setting', 'error');
});

$<HTMLInputElement>('start-minimized-toggle').addEventListener('change', async (e) => {
  await api.saveSettings({ startMinimized: (e.target as HTMLInputElement).checked });
});

// ─── Settings view ────────────────────────────────────────────────────────────
let previousView = 'view-mode-select';

$('btn-settings').addEventListener('click', () => {
  const active = document.querySelector<HTMLElement>('.view.active');
  if (active && active.id !== 'view-settings') previousView = active.id;
  showView('view-settings');
  refreshBlacklist();
  // The user may have changed it in Task Manager since the last time.
  api.getStartWithWindows().then(showStartWithWindows);
});

$('btn-back-settings').addEventListener('click', () => {
  showView(previousView);
});

// ─── Auto-update toggle ───────────────────────────────────────────────────────
api.getSettings().then((settings) => {
  $<HTMLInputElement>('auto-update-toggle').checked = settings.autoUpdate !== false;
});

$<HTMLInputElement>('auto-update-toggle').addEventListener('change', async (e) => {
  const enabled = (e.target as HTMLInputElement).checked;
  await api.setAutoUpdate(enabled);
  await api.saveSettings({ autoUpdate: enabled });
});

// ─── Check for updates ────────────────────────────────────────────────────────
api.getVersion().then((version) => { $('app-version').textContent = `AudioLink ${version}`; });

function describeUpdateCheck(check: UpdateCheck): string {
  switch (check.status) {
    case 'current':     return 'You have the latest version';
    case 'available':   return `Version ${check.version} is available`;
    case 'updating':    return 'The update is downloading';
    case 'unsupported': return 'Only the installed app can update';
    case 'failed':      return 'Could not check. Try again when you are online.';
  }
}

$('btn-check-updates').addEventListener('click', async () => {
  const button = $<HTMLButtonElement>('btn-check-updates');
  button.disabled = true;
  $('update-status').textContent = 'Checking for updates...';
  $('update-status').textContent = describeUpdateCheck(await api.checkForUpdates());
  button.disabled = false;
});

// ─── Home indicators ──────────────────────────────────────────────────────────
let isPcLinkConnected = false;

let thisPc = '';

interface RunningMode {
  title: string;
  detail: string;
  stop?: { label: string; icon?: string; run: () => void };
}

function getRunningModes(): RunningMode[] {
  const running: RunningMode[] = [];
  const listeners = (count: number, none = 'Waiting for listeners') => (count === 0 ? none : `To ${count} listener${count === 1 ? '' : 's'}`);
  if (getIsServerRunning())
    running.push({ title: 'Streaming', detail: listeners(getServerListenerCount(), 'Waiting for a listener'), stop: { label: 'Stop streaming', icon: 'stop', run: stopServer } });
  if (getIsBroadcastRunning())
    running.push({ title: 'Broadcasting', detail: listeners(getBroadcastListenerCount()), stop: { label: 'Stop broadcast', icon: 'stop', run: stopBroadcast } });
  const client = getClientSummary();
  if (client)
    running.push({
      title: client.title,
      detail: client.title === 'Connecting' ? `To ${client.name}` : `From ${client.name}`,
      stop: { label: client.title === 'Connecting' ? 'Cancel' : 'Disconnect', run: disconnectClient },
    });
  if (isPcLinkConnected) running.push({ title: 'PC Link connected', detail: 'Audio runs between the two PCs' });
  const routing = getRoutingSummary();
  if (routing) running.push({ title: 'Audio routing', detail: routing, stop: { label: 'Stop routing', icon: 'stop', run: stopRouting } });
  return running;
}

function updateHomeIndicators(): void {
  const show = (mode: string, text: string | null) => {
    const el = $(`${mode}-mode-live`);
    el.hidden = text === null;
    el.textContent = text;
  };
  const live = (count: number) => (count === 0 ? 'Waiting' : `Live, ${count} listener${count === 1 ? '' : 's'}`);
  const client = getClientSummary();
  show('server', getIsServerRunning() ? live(getServerListenerCount()) : null);
  show('broadcast', getIsBroadcastRunning() ? live(getBroadcastListenerCount()) : null);
  show('client', client && `${client.title}, ${client.name}`);
  show('pclink', isPcLinkConnected ? 'Connected' : null);
  const routing = getRoutingSummary();
  show('routing', routing && `Running, ${routing}`);
  $('client-mode-default').hidden = client !== null;

  // The top line describes the first running mode and names the others
  const [first, ...others] = getRunningModes();
  setHero('home', '', first?.title ?? 'Ready', first ? [first.detail, ...others.map((mode) => mode.title)].join(' · ') : thisPc);
  const stop = $('btn-home-stop');
  stop.hidden = !first?.stop;
  stop.replaceChildren(...(first?.stop?.icon ? [createIcon(first.stop.icon, 14)] : []), first?.stop?.label ?? '');
  stop.onclick = first?.stop?.run ?? null;

  // Drives the home logo animation: it only moves while audio is live
  document.body.classList.toggle(
    'is-live',
    getIsServerRunning() || getIsBroadcastRunning() || getIsClientConnected() || isPcLinkConnected || routing !== null
  );
}

/** The address can change while AudioLink runs, so ask again each time Home opens. */
async function refreshThisPc(): Promise<void> {
  const [name, ip] = await Promise.all([api.getHostName(), api.getLocalIP()]);
  thisPc = ip === '127.0.0.1' ? `This PC is ${name}, without a network` : `This PC is ${name}, ${ip}`;
  updateHomeIndicators();
}

setServerStateCallback(updateHomeIndicators);
setBroadcastStateCallback(updateHomeIndicators);
setClientStateCallback(updateHomeIndicators);
api.onPcLinkConnected((connected) => {
  isPcLinkConnected = connected;
  updateHomeIndicators();
});

initRouting(updateHomeIndicators, () => isPcLinkConnected);

// ─── Blacklist management ─────────────────────────────────────────────────────
function renderBlacklist(entries: BlacklistEntry[]): void {
  $('blacklist-empty').hidden = entries.length > 0;
  $('settings-blacklist-list').replaceChildren(...entries.map((entry) =>
    createDeviceRow('banned', entry.deviceName ?? entry.mac, `${entry.mac} · ${entry.ip}`, [{
      label: 'Unban',
      style: 'btn--xs btn--accent',
      run: async () => renderBlacklist(await api.removeFromBlacklist(entry.mac)),
    }])
  ));
}

async function refreshBlacklist(): Promise<void> {
  const entries = await api.getBlacklist();
  renderBlacklist(entries);
}

setBlacklistChangedCallback(refreshBlacklist);
setBcBlacklistChangedCallback(refreshBlacklist);

// ─── Home navigation ──────────────────────────────────────────────────────────
function goHome(): void {
  startDiscoverySession(false);
  refreshThisPc();
  showView('view-mode-select');
}

$('btn-home').addEventListener('click', goHome);
goHome();

// ─── Mode selection ───────────────────────────────────────────────────────────
$('btn-server-mode').addEventListener('click', () => {
  stopDiscoverySession();
  showView('view-server');
  if (!getIsServerRunning()) initServer();
});

$('btn-broadcast-mode').addEventListener('click', () => {
  stopDiscoverySession();
  showView('view-broadcast');
  if (!getIsBroadcastRunning()) initBroadcast();
});

$('btn-pclink').addEventListener('click', () => {
  stopDiscoverySession();
  showView('view-pclink');
});

$('btn-routing').addEventListener('click', () => {
  stopDiscoverySession();
  showView('view-routing');
});

// PC Link is a separate page that covers its view. The view has no size while
// another view is open, so its size also says when to hide the page.
function placePcLink(): void {
  const { x, y, width, height } = $('view-pclink').getBoundingClientRect();
  api.placePcLink(width > 0 && height > 0 ? { x, y, width, height } : null);
}
new ResizeObserver(placePcLink).observe($('view-pclink'));
placePcLink();

$('btn-client-mode').addEventListener('click', openClient);

// ─── Back navigation — does NOT stop the stream ───────────────────────────────
$('btn-back-server').addEventListener('click', goHome);
$('btn-back-broadcast').addEventListener('click', goHome);
$('btn-back-routing').addEventListener('click', goHome);
api.onPcLinkBack(goHome);

$('btn-back-client').addEventListener('click', goHome);

// ─── Update bar ───────────────────────────────────────────────────────────────
function showUpdateBar(text: string, showInstallBtn = false): void {
  document.body.classList.add('has-update');
  $('update-text').textContent = text;
  $<HTMLButtonElement>('btn-install-update').style.display = showInstallBtn ? 'block' : 'none';
}

api.onUpdateChecking(() => console.log('[updater] checking for updates'));
api.onUpdateNotAvailable(() => { console.log('[updater] up to date'); document.body.classList.remove('has-update'); });
api.onUpdateAvailable((version) => showUpdateBar(`Version ${version} is available`, true));
api.onUpdateProgress((percent) => showUpdateBar(`Downloading update... ${percent}%`));
api.onUpdateDownloaded((version) => showUpdateBar(`Installing version ${version}...`));
api.onUpdateError(() => {
  document.body.classList.remove('has-update');
});

$('btn-install-update').addEventListener('click', () => api.installUpdate());

// ─── Settings Export / Import ─────────────────────────────────────────────────
$('btn-export-settings').addEventListener('click', async () => {
  const result = await api.exportSettings();
  if (result.success) showToast('Settings exported', 'success');
  else if (result.error) showToast(`Export failed: ${result.error}`, 'error');
});

$('btn-import-settings').addEventListener('click', async () => {
  const result = await api.importSettings();
  if (!result.success) {
    if (result.error) showToast(`Import failed: ${result.error}`, 'error');
    return;
  }
  const s = result.settings!;
  if (s.theme) applyTheme(s.theme);
  $<HTMLInputElement>('minimize-to-tray-toggle').checked = s.minimizeToTray !== false;
  $<HTMLInputElement>('start-minimized-toggle').checked = s.startMinimized === true;
  if (s.windowOpacity !== undefined) {
    const pct = Math.round(s.windowOpacity * 100);
    $<HTMLInputElement>('opacity-slider').value = String(pct);
    $<HTMLSpanElement>('opacity-value').textContent = `${pct}%`;
    syncSliderFill($<HTMLInputElement>('opacity-slider'));
    api.setWindowOpacity(s.windowOpacity);
  }
  if (s.hotkeys) {
    showHotkeys(s.hotkeys);
    api.registerHotkeys(s.hotkeys);
  }
  if (s.autoUpdate !== undefined) {
    $<HTMLInputElement>('auto-update-toggle').checked = s.autoUpdate;
    await api.setAutoUpdate(s.autoUpdate);
  }
  showToast('Settings imported', 'success');
});

// ─── Global Hotkeys ───────────────────────────────────────────────────────────
// The field shows a readable text. The accelerator that Electron needs is in data-accelerator.
function showHotkey(id: string, accelerator = ''): void {
  const input = $<HTMLInputElement>(id);
  input.dataset.accelerator = accelerator;
  input.value = accelerator.replace('Control', 'Ctrl').split('+').join(' + ');
}

function showHotkeys(hotkeys: HotkeySettings): void {
  showHotkey('hk-mute', hotkeys.mute);
  showHotkey('hk-volume-up', hotkeys.volumeUp);
  showHotkey('hk-volume-down', hotkeys.volumeDown);
  showHotkey('hk-disconnect', hotkeys.disconnect);
}

function keyEventToAccelerator(e: KeyboardEvent): string | null {
  const mods: string[] = [];
  if (e.ctrlKey)  mods.push('Control');
  if (e.altKey)   mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey)  mods.push('Meta');
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return null;

  const keyMap: Record<string, string> = {
    ' ': 'Space', 'ArrowUp': 'Up', 'ArrowDown': 'Down',
    'ArrowLeft': 'Left', 'ArrowRight': 'Right',
    'Escape': 'Escape', 'Enter': 'Return',
    'Backspace': 'Backspace', 'Delete': 'Delete',
    'AudioVolumeMute': 'VolumeMute',
    'AudioVolumeUp': 'VolumeUp', 'AudioVolumeDown': 'VolumeDown',
    'MediaPlayPause': 'MediaPlayPause', 'MediaStop': 'MediaStop',
    'MediaTrackNext': 'MediaNextTrack', 'MediaTrackPrevious': 'MediaPreviousTrack',
  };
  const mapped = keyMap[e.key] ?? (e.key.length === 1 ? e.key.toUpperCase() : null);
  if (!mapped) return null;

  const isMedia = e.key.startsWith('Audio') || e.key.startsWith('Media');
  if (!isMedia && mods.length === 0) return null;

  return [...mods, mapped].join('+');
}

async function saveAndRegisterHotkeys(): Promise<void> {
  const hotkeys = {
    mute:       $('hk-mute').dataset.accelerator        || undefined,
    volumeUp:   $('hk-volume-up').dataset.accelerator   || undefined,
    volumeDown: $('hk-volume-down').dataset.accelerator || undefined,
    disconnect: $('hk-disconnect').dataset.accelerator  || undefined,
  };
  await api.saveSettings({ hotkeys });
  await api.registerHotkeys(hotkeys);
}

function wireHotkeyInput(input: HTMLInputElement): void {
  input.addEventListener('focus', () => { input.value = 'Press keys…'; });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) return;
    e.preventDefault();
    const acc = keyEventToAccelerator(e);
    if (!acc) return;
    input.dataset.accelerator = acc;
    input.blur();
    saveAndRegisterHotkeys();
  });
  input.addEventListener('blur', () => showHotkey(input.id, input.dataset.accelerator));
}

(['hk-mute', 'hk-volume-up', 'hk-volume-down', 'hk-disconnect'] as const).forEach((id) => {
  wireHotkeyInput($<HTMLInputElement>(id));
});

document.querySelectorAll<HTMLButtonElement>('.hk-clear').forEach((btn) => {
  btn.addEventListener('click', () => {
    showHotkey(btn.dataset.target!);
    saveAndRegisterHotkeys();
  });
});

api.onHotkeyTriggered((action) => {
  if (action === 'mute')        toggleMute();
  if (action === 'volume-up')   adjustVolume(10);
  if (action === 'volume-down') adjustVolume(-10);
  if (action === 'disconnect')  disconnectClient();
});
