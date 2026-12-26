import { createIcon } from './utils';

export interface MenuItem {
  label: string;
  detail?: string;
  /** Name of an icon, used without `image`. */
  icon?: string;
  image?: string;
  color?: string;
  checked?: boolean;
  danger?: boolean;
  run: () => void;
}

export interface MenuGroup {
  title?: string;
  items: MenuItem[];
}

let open: { menu: HTMLElement; anchor: HTMLElement; close: (focus: boolean) => void } | null = null;

function createItem(item: MenuItem, close: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `menu-item${item.danger ? ' menu-item--danger' : ''}`;
  button.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemradio');
  if (item.checked !== undefined) button.setAttribute('aria-checked', String(item.checked));
  button.tabIndex = -1;
  if (item.image) {
    const image = document.createElement('img');
    image.src = item.image;
    image.alt = '';
    button.append(image);
  } else if (item.color) {
    const swatch = document.createElement('span');
    swatch.className = 'menu-swatch';
    swatch.style.background = item.color;
    button.append(swatch);
  } else if (item.icon) {
    button.append(createIcon(item.icon, 16));
  }
  const label = document.createElement('span');
  label.className = 'menu-label';
  label.textContent = item.label;
  button.append(label);
  if (item.detail) {
    const detail = document.createElement('small');
    detail.textContent = item.detail;
    button.append(detail);
  }
  button.addEventListener('click', () => {
    close();
    item.run();
  });
  return button;
}

/** Opens a menu below (or above) a button. A second call on the same button closes it. */
export function openMenu(anchor: HTMLElement, label: string, groups: MenuGroup[], empty = ''): void {
  const same = open?.anchor === anchor;
  open?.close(same);
  if (same) return;

  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.popover = 'manual';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', label);
  menu.tabIndex = -1;

  const close = (focus: boolean): void => {
    if (open?.menu !== menu) return;
    open = null;
    document.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('resize', onLeave);
    menu.remove();
    anchor.setAttribute('aria-expanded', 'false');
    if (focus) anchor.focus();
  };
  const onLeave = (): void => close(false);
  const onOutside = (event: Event): void => {
    const target = event.target as Node;
    if (!menu.contains(target) && !anchor.contains(target)) close(false);
  };

  for (const { title, items } of groups) {
    if (items.length === 0) continue;
    if (title) {
      const heading = document.createElement('p');
      heading.className = 'menu-title';
      heading.textContent = title;
      menu.append(heading);
    }
    menu.append(...items.map((item) => createItem(item, () => close(true))));
  }
  if (menu.childElementCount === 0) {
    const text = document.createElement('p');
    text.className = 'menu-title';
    text.textContent = empty;
    menu.append(text);
  }

  menu.addEventListener('keydown', (event) => {
    const items = [...menu.querySelectorAll<HTMLElement>('.menu-item')];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: -1 }[event.key];
    if (next !== undefined) items.at(next % items.length)?.focus();
    else if (event.key === 'Escape' || event.key === 'Tab') close(true);
    else return;
    event.preventDefault();
  });

  document.body.append(menu);
  menu.showPopover();
  const box = anchor.getBoundingClientRect();
  const width = Math.max(box.width, Math.min(menu.offsetWidth + 2, 280));
  const below = window.innerHeight - box.bottom - 12;
  const above = box.top - 12;
  const up = below < Math.min(menu.scrollHeight, 200) && above > below;
  Object.assign(menu.style, {
    left: `${Math.max(8, Math.min(box.left, window.innerWidth - width - 8))}px`,
    width: `${width}px`,
    maxHeight: `${Math.min(320, up ? above : below)}px`,
    top: up ? 'auto' : `${box.bottom + 4}px`,
    bottom: up ? `${window.innerHeight - box.top + 4}px` : 'auto',
  });
  anchor.setAttribute('aria-expanded', 'true');
  open = { menu, anchor, close };
  document.addEventListener('pointerdown', onOutside, true);
  window.addEventListener('resize', onLeave);
  (menu.querySelector<HTMLElement>('[aria-checked="true"], .menu-item') ?? menu).focus();
}
