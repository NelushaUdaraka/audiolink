import type { ElectronAPI } from '../types';

export const api: ElectronAPI = window.electronAPI;

export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Element #${id} not found`);
  return el as T;
}

let toastTimeout: ReturnType<typeof setTimeout> | null = null;

export function showToast(message: string, type: '' | 'error' | 'success' = ''): void {
  let toast = document.querySelector<HTMLDivElement>('.toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.className = 'toast';
    // Announced politely by screen readers without stealing focus
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-atomic', 'true');
    document.body.appendChild(toast);
  }

  if (toastTimeout) { clearTimeout(toastTimeout); toastTimeout = null; }

  toast.textContent = message;
  // Remove 'show', force a synchronous reflow so the browser sees the change,
  // then immediately re-add 'show'. This restarts the CSS transition without
  // requestAnimationFrame (which pauses when the window is hidden/minimised).
  toast.className = `toast ${type}`;
  void toast.offsetWidth;
  toast.classList.add('show');

  toastTimeout = setTimeout(() => {
    toast!.classList.remove('show');
    toastTimeout = null;
  }, Math.max(3000, message.length * 70));  // Long texts need time to read
}

// Safety net: if a toast is still visible when the window regains focus but
// its dismiss timer already fired (e.g. rAF race while backgrounded), close it.
window.addEventListener('focus', () => {
  const toast = document.querySelector<HTMLDivElement>('.toast.show');
  if (toast && !toastTimeout) {
    toastTimeout = setTimeout(() => {
      toast.classList.remove('show');
      toastTimeout = null;
    }, 1500);
  }
});

/** Mirrors a range input's position into --fill so CSS can paint the filled track. */
export function syncSliderFill(slider: HTMLInputElement): void {
  const min = Number(slider.min || 0);
  const max = Number(slider.max || 100);
  const pct = ((Number(slider.value) - min) / (max - min)) * 100;
  slider.style.setProperty('--fill', `${pct}%`);
}

export function showView(viewId: string): void {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  $(viewId).classList.add('active');
}

export type HeroState = '' | 'wait' | 'live' | 'error';

/** Says what a mode is doing, at the top of its screen. */
export function setHero(prefix: 'home' | 'server' | 'bc' | 'client', state: HeroState, title: string, detail: string): void {
  const hero = $(`${prefix}-hero`);
  if (state) hero.dataset.state = state;
  else delete hero.dataset.state;
  $(`${prefix}-hero-title`).textContent = title;
  $(`${prefix}-hero-detail`).textContent = detail;
}

export function createIcon(name: string, size: number): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);
  return svg;
}

interface DeviceAction {
  label: string;
  style: string;
  disabled?: boolean;
  run: () => void;
}

/** One row of a device list. The names come from the network, so they are only ever set as text. */
export function createDeviceRow(
  kind: 'listener' | 'server' | 'banned',
  name: string,
  meta: string,
  actions: DeviceAction[]
): HTMLLIElement {
  const row = document.createElement('li');
  row.className = `device device--${kind}`;

  const icon = document.createElement('span');
  icon.className = 'device-icon';
  icon.appendChild(createIcon(kind === 'banned' ? 'ban' : 'monitor', 16));

  const text = document.createElement('span');
  text.className = 'device-text';
  for (const [className, value] of [['device-name', name], ['device-meta', meta]]) {
    const line = document.createElement('span');
    line.className = className;
    line.textContent = value;
    line.title = value;
    text.appendChild(line);
  }

  const buttons = document.createElement('span');
  buttons.className = 'device-actions';
  for (const action of actions) {
    const button = document.createElement('button');
    button.className = `btn ${action.style}`;
    button.textContent = action.label;
    button.disabled = action.disabled ?? false;
    button.setAttribute('aria-label', `${action.label} ${name}`);
    button.addEventListener('click', action.run);
    buttons.appendChild(button);
  }

  row.append(icon, text, buttons);
  return row;
}

export interface Listener {
  ip: string;
  mac: string | null;
  deviceName: string | null;
}

export function createListenerRow(listener: Listener, onKick: () => void, onBan: () => void): HTMLLIElement {
  const { ip, mac, deviceName } = listener;
  return createDeviceRow('listener', deviceName ?? ip, mac ? `${ip} · ${mac}` : ip, [
    { label: 'Kick', style: 'btn--xs btn--quiet btn--kick', run: onKick },
    { label: 'Ban', style: 'btn--xs btn--quiet btn--ban', run: onBan },
  ]);
}

/** While streaming, the PIN is shown as text because it can't be changed. */
export function lockPin(prefix: 'server' | 'bc', locked: boolean, pin: string): void {
  $(`${prefix}-pin-edit`).hidden = locked;
  const text = $(`${prefix}-pin-locked`);
  text.hidden = !locked;
  if (!pin) { text.textContent = 'No PIN'; return; }
  const digits = document.createElement('strong');
  digits.textContent = pin;
  text.replaceChildren(createIcon('lock', 14), digits);
}

export async function copyAddress(ip: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(`${ip}:8765`);
    showToast('Address copied', 'success');
  } catch {
    showToast('Could not copy the address', 'error');
  }
}
