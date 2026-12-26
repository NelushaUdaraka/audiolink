import './styles/routing.css';
import { CABLE_COLORS, type RoutingCable, type RoutingOption, type RoutingView } from '../routing-types';
import { openMenu, type MenuItem } from './menu';
import { $, api, createIcon, showToast, syncSliderFill } from './utils';

type Input = RoutingView['inputs'][number];
type Output = RoutingView['outputs'][number];

const SVG = 'http://www.w3.org/2000/svg';
/** Pointer movement, in pixels, that turns a click on a plus button into a drag. */
const DRAG_START = 4;

let view: RoutingView | null = null;
let stateCallback = (): void => {};
let isPcLinkConnected: () => boolean = () => false;
let warnedOfPcLink = false;
let selected = ''; // The key of the chosen cable.
const act = api.routingAct;

const cableKey = ({ input, output }: Pick<RoutingCable, 'input' | 'output'>): string => `${input}\n${output}`;
const colorOf = (output: Output): string => `var(--cable-${output.color + 1})`;

// ─── Small parts ──────────────────────────────────────────────────────────────

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const created = document.createElement(tag);
  created.className = className;
  created.append(...children);
  return created;
}

function iconButton(className: string, icon: string, size: number, onClick: (event: MouseEvent) => void): HTMLButtonElement {
  const button = element('button', `route-button ${className}`, createIcon(icon, size));
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

function setLabel(button: HTMLElement, label: string): void {
  button.title = label;
  button.setAttribute('aria-label', label);
}

function setText(target: HTMLElement, text: string): void {
  if (target.textContent !== text) target.textContent = text;
}

/** "Headphones" gets headphones, "CABLE Input" gets a cable, and so on. */
function outputIcon({ name, detail, device }: Output | (RoutingOption & { device?: string })): string {
  const text = `${name} ${detail} ${device ?? ''}`;
  if (/\bcable\b|virtual audio|voicemeeter|wave link/i.test(text)) return 'cable';
  return /head|\bear|buds|airpods/i.test(text) ? 'client' : 'speaker';
}

class Meter {
  readonly root = element('div', 'route-meter');
  private readonly bar = element('div', 'route-meter-bar');
  constructor() {
    this.root.setAttribute('aria-hidden', 'true');
    this.root.append(this.bar);
  }
  /** Shows a sample from 0 to 1 on a scale of 60 dB, as people hear it. */
  set(level: number): void {
    const width = level > 0.001 ? Math.min(1, 1 + Math.log10(level) / 3) : 0;
    this.bar.style.width = `${Math.round(width * 100)}%`;
  }
}

/** Volume, mute and level, as in every row of the screen. */
class VolumeRow {
  readonly slider = element('input', 'slider');
  readonly meter = new Meter();
  readonly root: HTMLElement;
  private readonly mute: HTMLButtonElement;
  private muted = false;
  private holding = false;

  constructor(onVolume: (volume: number) => void, onMute: (muted: boolean) => void) {
    this.slider.type = 'range';
    this.slider.max = '100';
    this.slider.addEventListener('pointerdown', () => { this.holding = true; });
    this.slider.addEventListener('change', () => { this.holding = false; });
    this.slider.addEventListener('pointerup', () => { this.holding = false; });
    this.slider.addEventListener('input', () => {
      this.showVolume();
      onVolume(Number(this.slider.value));
    });
    this.slider.addEventListener('dblclick', () => {
      this.slider.value = '100';
      this.showVolume();
      onVolume(100);
    });
    this.mute = iconButton('route-mute', 'volume', 15, () => onMute(!this.muted));
    this.mute.append(createIcon('muted', 15));
    this.root = element('div', 'route-volume', element('div', 'route-slider', this.slider, this.meter.root), this.mute);
  }

  update(name: string, volume: number, muted: boolean): void {
    this.slider.setAttribute('aria-label', `Volume of ${name}`);
    // The value on its way back must not move a slider that the user holds.
    if (!this.holding && Number(this.slider.value) !== volume) this.slider.value = String(volume);
    this.showVolume();
    this.muted = muted;
    this.mute.setAttribute('aria-pressed', String(muted));
    setLabel(this.mute, muted ? `Unmute ${name}` : `Mute ${name}`);
    this.root.classList.toggle('is-muted', muted);
  }

  private showVolume(): void {
    syncSliderFill(this.slider);
    this.slider.title = `${this.slider.value}%`;
    this.slider.setAttribute('aria-valuetext', `${this.slider.value}%`);
  }
}

/** Swaps the name for a text field until Enter, Escape or a click elsewhere. */
function rename(label: HTMLElement, id: string, name: string): void {
  const field = element('input', 'route-rename');
  field.value = name;
  field.maxLength = 60;
  field.setAttribute('aria-label', 'Name');
  let done = false;
  const finish = (save: boolean): void => {
    if (done) return;
    done = true;
    field.replaceWith(label);
    if (save && field.value.trim() !== name) act({ type: 'rename', id, name: field.value });
  };
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === 'Escape') finish(event.key === 'Enter');
  });
  field.addEventListener('blur', () => finish(true));
  label.replaceWith(field);
  field.select();
}

// ─── Cards ────────────────────────────────────────────────────────────────────

class CableRow {
  readonly volume: VolumeRow;
  readonly root: HTMLElement;
  readonly port = element('span', 'route-port');
  private readonly name = element('span', 'route-row-name');
  private icon = '';

  constructor(input: string, output: string) {
    this.volume = new VolumeRow(
      (volume) => act({ type: 'set-volume', input, output, volume }),
      (muted) => act({ type: 'set-muted', input, output, muted })
    );
    this.root = element('div', 'route-row', this.name, this.volume.root, this.port);
    this.port.addEventListener('click', () => select(cableKey({ input, output })));
  }

  update(input: Input, output: Output, cable: RoutingCable): void {
    const icon = outputIcon(output);
    if (icon !== this.icon || this.name.textContent !== output.name) this.name.replaceChildren(createIcon(icon, 13), output.name);
    this.icon = icon;
    this.name.title = output.name;
    this.root.style.setProperty('--cable', colorOf(output));
    this.root.classList.toggle('is-away', !output.available);
    this.volume.update(`${input.name} on ${output.name}`, cable.volume, cable.muted);
  }
}

class InputCard {
  readonly root = element('section', 'route-card route-input');
  readonly meter = new Meter();
  readonly rows = new Map<string, CableRow>();
  /** Where the cables of a collapsed card start. */
  readonly joint = element('span', 'route-port route-joint');
  private readonly icon = element('span', 'route-icon');
  private readonly name = element('h2', 'route-name');
  private readonly detail = element('p', 'route-detail');
  private readonly note = element('p', 'route-note');
  private readonly mixer = element('button', 'btn btn--xs', 'Open volume mixer');
  private readonly list = element('div', 'route-rows');
  private readonly fold: HTMLButtonElement;
  private readonly more: HTMLButtonElement;
  private readonly plus: HTMLButtonElement;
  private input!: Input;
  private shownIcon = '';

  constructor(id: string) {
    this.fold = iconButton('route-fold', 'chevron', 14, () => act({ type: 'collapse', input: id, collapsed: !this.input.collapsed }));
    this.more = iconButton('', 'more', 15, () => this.openMenu());
    this.plus = iconButton('route-plus', 'connect', 17, () => this.chooseOutput());
    this.mixer.type = 'button';
    this.mixer.addEventListener('click', () => act({ type: 'open-volume-mixer' }));
    this.more.setAttribute('aria-haspopup', 'menu');
    this.plus.setAttribute('aria-haspopup', 'menu');
    const head = element('div', 'route-head', this.icon, this.name, this.more, this.fold);
    this.root.append(head, this.detail, this.meter.root, this.note, this.mixer, this.list, this.plus, this.joint);
    startConnectionDrag(this.plus, id);
    makeSortable(this.root, head, id);
  }

  update(input: Input, cables: RoutingCable[], outputs: Map<string, Output>): void {
    this.input = input;
    const icon = input.icon || (input.kind === 'mic' ? 'mic' : 'app');
    if (icon !== this.shownIcon) {
      this.shownIcon = icon;
      if (input.icon) {
        const image = element('img', '');
        image.src = input.icon;
        image.alt = '';
        this.icon.replaceChildren(image);
      } else {
        this.icon.replaceChildren(createIcon(icon, 16));
      }
    }
    setText(this.name, input.name);
    this.name.title = input.name;
    setText(this.detail, input.detail);
    this.detail.hidden = input.detail === '';
    setText(this.note, input.note);
    this.note.hidden = input.note === '';
    this.mixer.hidden = !input.cannotMove;
    this.root.setAttribute('aria-label', input.name);
    this.root.classList.toggle('is-away', !input.available);
    this.root.classList.toggle('is-collapsed', input.collapsed);
    this.fold.setAttribute('aria-expanded', String(!input.collapsed));
    this.fold.hidden = cables.length === 0;
    setLabel(this.fold, input.collapsed ? `Show the cables of ${input.name}` : `Hide the cables of ${input.name}`);
    setLabel(this.more, `Options for ${input.name}`);
    setLabel(this.plus, `Connect ${input.name} to an output`);
    this.list.hidden = input.collapsed;
    this.plus.hidden = input.collapsed;
    this.joint.hidden = !input.collapsed || cables.length === 0;

    for (const [output, row] of this.rows) {
      if (cables.some((cable) => cable.output === output)) continue;
      row.root.remove();
      this.rows.delete(output);
    }
    for (const cable of cables) {
      let row = this.rows.get(cable.output);
      if (!row) {
        row = new CableRow(input.id, cable.output);
        this.rows.set(cable.output, row);
        this.list.append(row.root);
      }
      row.update(input, outputs.get(cable.output)!, cable);
    }
  }

  private chooseOutput(): void {
    const free = view!.outputs.filter(({ id }) => !this.rows.has(id));
    openMenu(
      this.plus,
      'Outputs',
      [
        { items: free.map((output) => ({ label: output.name, detail: output.detail, color: colorOf(output), run: () => connect(this.input.id, output.id) })) },
        {
          title: 'Add and connect',
          items: view!.devices.map((device) => ({
            label: device.name,
            detail: device.detail,
            icon: outputIcon(device),
            run: () => {
              act({ type: 'add-output', id: device.target });
              connect(this.input.id, device.target);
            },
          })),
        },
      ],
      'Connected to every output'
    );
  }

  private openMenu(): void {
    const { id, name } = this.input;
    const inputs = view!.inputs;
    const index = inputs.findIndex((input) => input.id === id);
    const cables = view!.cables.filter((cable) => cable.input === id);
    const muted = cables.length > 0 && cables.every((cable) => cable.muted);
    const items: MenuItem[] = [{ label: 'Rename', icon: 'edit', run: () => rename(this.name, id, name) }];
    if (cables.length > 0)
      items.push({
        label: muted ? 'Unmute on all outputs' : 'Mute on all outputs',
        icon: muted ? 'volume' : 'muted',
        run: () => act({ type: 'mute-input', input: id, muted: !muted }),
      });
    if (index > 0) items.push({ label: 'Move up', icon: 'up', run: () => act({ type: 'move-input', input: id, before: inputs[index - 1].id }) });
    if (index < inputs.length - 1)
      items.push({ label: 'Move down', icon: 'down', run: () => act({ type: 'move-input', input: id, before: inputs[index + 2]?.id ?? null }) });
    items.push({ label: 'Remove', icon: 'trash', danger: true, run: () => act({ type: 'remove', id }) });
    openMenu(this.more, `Options for ${name}`, [{ items }]);
  }
}

class OutputCard {
  readonly root = element('section', 'route-card route-output');
  readonly port = element('span', 'route-port');
  readonly volume: VolumeRow;
  private readonly icon = element('span', 'route-icon');
  private readonly name = element('h2', 'route-name');
  private readonly detail = element('p', 'route-detail');
  private readonly note = element('p', 'route-note');
  private readonly more: HTMLButtonElement;
  private output!: Output;
  private shownIcon = '';

  constructor(id: string) {
    this.volume = new VolumeRow(
      (volume) => act({ type: 'set-output-volume', output: id, volume }),
      (muted) => act({ type: 'set-output-muted', output: id, muted })
    );
    this.more = iconButton('', 'more', 15, () => this.openMenu());
    this.more.setAttribute('aria-haspopup', 'menu');
    this.root.dataset.output = id;
    this.root.append(element('div', 'route-head', this.icon, this.name, this.more), this.detail, this.volume.root, this.note, this.port);
  }

  update(output: Output): void {
    this.output = output;
    const icon = outputIcon(output);
    if (icon !== this.shownIcon) this.icon.replaceChildren(createIcon(icon, 16));
    this.shownIcon = icon;
    setText(this.name, output.name);
    this.name.title = output.name;
    setText(this.detail, output.detail);
    this.detail.title = output.detail;
    this.detail.hidden = output.detail === '';
    setText(this.note, output.note);
    this.note.hidden = output.note === '';
    this.root.setAttribute('aria-label', output.name);
    this.root.classList.toggle('is-away', !output.available);
    this.root.style.setProperty('--cable', colorOf(output));
    this.volume.root.inert = !output.available;
    this.volume.update(output.name, output.volume, output.muted);
    setLabel(this.more, `Options for ${output.name}`);
  }

  private openMenu(): void {
    const { id, name, color } = this.output;
    const colors = CABLE_COLORS.map((label, index) => ({
      label,
      color: `var(--cable-${index + 1})`,
      checked: index === color,
      run: () => act({ type: 'set-color', output: id, color: index }),
    }));
    openMenu(this.more, `Options for ${name}`, [
      {
        items: [
          { label: 'Rename', icon: 'edit', run: () => rename(this.name, id, name) },
          // The first menu closes before this one opens on the same button.
          { label: 'Change colour', icon: 'palette', run: () => openMenu(this.more, 'Cable colour', [{ items: colors }]) },
          { label: 'Remove', icon: 'trash', danger: true, run: () => act({ type: 'remove', id }) },
        ],
      },
    ]);
  }
}

const inputCards = new Map<string, InputCard>();
const outputCards = new Map<string, OutputCard>();

/** Keeps one card for each entry, in the same order, without rebuilding any. */
function syncCards<T extends { id: string }, C extends { root: HTMLElement }>(list: HTMLElement, cards: Map<string, C>, entries: T[], create: (id: string) => C): void {
  for (const [id, card] of cards) {
    if (entries.some((entry) => entry.id === id)) continue;
    card.root.remove();
    cards.delete(id);
  }
  entries.forEach(({ id }, index) => {
    let card = cards.get(id);
    if (!card) {
      card = create(id);
      cards.set(id, card);
    }
    if (list.children[index] !== card.root) list.insertBefore(card.root, list.children[index] ?? null);
  });
}

// ─── Cables ───────────────────────────────────────────────────────────────────

function connect(input: string, output: string): void {
  if (view?.cables.some((cable) => cable.input === input && cable.output === output)) return;
  act({ type: 'connect', input, output });
  if (isPcLinkConnected() && !warnedOfPcLink) {
    warnedOfPcLink = true;
    showToast('PC Link cannot send a call from an output where AudioLink plays too');
  }
}

function select(key: string): void {
  selected = key;
  drawCables();
}

function disconnectSelected(): void {
  const [input, output] = selected.split('\n');
  selected = '';
  if (output) act({ type: 'disconnect', input, output });
}

function centre(target: Element): [number, number] {
  const board = $('routing-board').getBoundingClientRect();
  const box = target.getBoundingClientRect();
  return [box.left + box.width / 2 - board.left, box.top + box.height / 2 - board.top];
}

function curve([x1, y1]: [number, number], [x2, y2]: [number, number]): string {
  const bend = Math.max(24, (x2 - x1) * 0.55);
  return `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`;
}

function path(className: string, d: string): SVGPathElement {
  const created = document.createElementNS(SVG, 'path');
  created.setAttribute('class', className);
  created.setAttribute('d', d);
  return created;
}

function drawCables(): void {
  const board = $('routing-board');
  if (!view || board.offsetWidth === 0) return;
  const svg = $('routing-cables') as unknown as SVGSVGElement;
  const button = $('routing-cut');
  const focused = document.activeElement?.closest('.route-cable')?.getAttribute('data-key');
  let chosen: { x: number; y: number; name: string } | null = null;

  svg.replaceChildren(
    ...view.cables.flatMap((cable) => {
      const input = view!.inputs.find(({ id }) => id === cable.input);
      const output = view!.outputs.find(({ id }) => id === cable.output);
      const card = inputCards.get(cable.input);
      const from = input?.collapsed ? card?.joint : card?.rows.get(cable.output)?.port;
      const to = outputCards.get(cable.output)?.port;
      if (!input || !output || !from || !to) return [];
      const [start, end] = [centre(from), centre(to)];
      const d = curve(start, end);
      const key = cableKey(cable);
      const name = `from ${input.name} to ${output.name}`;
      const group = document.createElementNS(SVG, 'g');
      group.setAttribute('class', `route-cable${key === selected ? ' is-selected' : ''}${cable.muted ? ' is-muted' : ''}${output.available && input.available ? '' : ' is-away'}`);
      group.setAttribute('style', `--cable: ${colorOf(output)}`);
      group.setAttribute('data-key', key);
      group.setAttribute('role', 'button');
      group.setAttribute('tabindex', '0');
      group.setAttribute('aria-label', `Cable ${name}, volume ${cable.volume}%${cable.muted ? ', muted' : ''}. Press Delete to remove it`);
      // The wide, clear line makes the thin one easy to click.
      group.append(path('route-hit', d), path('route-line', d));
      group.addEventListener('click', () => select(key));
      group.addEventListener('focus', () => { if (selected !== key) select(key); });
      if (key === selected) chosen = { x: (start[0] + end[0]) / 2, y: (start[1] + end[1]) / 2, name };
      return [group];
    })
  );
  if (focused) ([...svg.children].find((group) => group.getAttribute('data-key') === focused) as SVGElement | undefined)?.focus();

  const cut = chosen as { x: number; y: number; name: string } | null;
  button.hidden = cut === null;
  if (cut) {
    button.style.left = `${cut.x}px`;
    button.style.top = `${cut.y}px`;
    setLabel(button, `Remove the cable ${cut.name}`);
  }
}

/** Dragging from the plus button draws a cable that follows the pointer. */
function startConnectionDrag(plus: HTMLButtonElement, input: string): void {
  plus.addEventListener('pointerdown', (down) => {
    if (down.button !== 0) return;
    const line = path('route-draft', '');
    let dragging = false;
    let target: HTMLElement | null = null;
    plus.setPointerCapture(down.pointerId);

    const setTarget = (next: HTMLElement | null): void => {
      target?.classList.remove('is-target');
      target = next;
      target?.classList.add('is-target');
    };
    const onMove = (event: PointerEvent): void => {
      if (!dragging && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < DRAG_START) return;
      if (!dragging) {
        dragging = true;
        $('routing-draft').append(line);
      }
      const board = $('routing-board').getBoundingClientRect();
      line.setAttribute('d', curve(centre(plus), [event.clientX - board.left, event.clientY - board.top]));
      setTarget(document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('.route-output') ?? null);
    };
    const onEnd = (event: PointerEvent): void => {
      plus.removeEventListener('pointermove', onMove);
      plus.removeEventListener('pointerup', onEnd);
      plus.removeEventListener('pointercancel', onEnd);
      line.remove();
      const output = target?.dataset.output;
      setTarget(null);
      if (!dragging) return;
      // The click that follows a drag must not open the menu.
      const swallow = (click: Event): void => click.stopImmediatePropagation();
      plus.addEventListener('click', swallow, { capture: true });
      setTimeout(() => plus.removeEventListener('click', swallow, { capture: true }), 0);
      if (event.type === 'pointerup' && output) connect(input, output);
    };
    plus.addEventListener('pointermove', onMove);
    plus.addEventListener('pointerup', onEnd);
    plus.addEventListener('pointercancel', onEnd);
  });
}

/** Dragging the head of an input card moves the card. */
function makeSortable(card: HTMLElement, head: HTMLElement, id: string): void {
  head.draggable = true;
  head.addEventListener('dragstart', (event) => {
    event.dataTransfer!.setData('text/plain', id);
    event.dataTransfer!.effectAllowed = 'move';
    event.dataTransfer!.setDragImage(card, 20, 20);
    $('routing-inputs').dataset.dragging = id;
  });
  head.addEventListener('dragend', () => { delete $('routing-inputs').dataset.dragging; });
  card.addEventListener('dragover', (event) => {
    if ($('routing-inputs').dataset.dragging) event.preventDefault();
  });
  card.addEventListener('drop', (event) => {
    const moved = $('routing-inputs').dataset.dragging;
    if (!moved || moved === id) return;
    event.preventDefault();
    const box = card.getBoundingClientRect();
    const inputs = view!.inputs;
    const index = inputs.findIndex((input) => input.id === id);
    const before = event.clientY < box.top + box.height / 2 ? id : (inputs[index + 1]?.id ?? null);
    act({ type: 'move-input', input: moved, before });
  });
}

// ─── Screen ───────────────────────────────────────────────────────────────────

function render(next: RoutingView): void {
  view = next;
  const outputs = new Map(next.outputs.map((output) => [output.id, output]));
  syncCards($('routing-inputs'), inputCards, next.inputs, (id) => new InputCard(id));
  syncCards($('routing-outputs'), outputCards, next.outputs, (id) => new OutputCard(id));
  for (const input of next.inputs) inputCards.get(input.id)!.update(input, next.cables.filter((cable) => cable.input === input.id), outputs);
  for (const output of next.outputs) outputCards.get(output.id)!.update(output);
  $('routing-no-inputs').hidden = next.inputs.length > 0;
  $('routing-no-outputs').hidden = next.outputs.length > 0;

  const toggle = $('btn-routing-toggle');
  toggle.hidden = next.cables.length === 0 || next.error !== '';
  toggle.classList.toggle('btn--primary', !next.on);
  if (toggle.dataset.on !== String(next.on)) {
    toggle.dataset.on = String(next.on);
    toggle.replaceChildren(createIcon(next.on ? 'stop' : 'play', 12), next.on ? 'Stop routing' : 'Start routing');
  }
  $('routing-board').classList.toggle('is-off', !next.on);
  $('routing-error').hidden = next.error === '';
  $('routing-error-text').textContent = next.error;
  if (!next.cables.some((cable) => cableKey(cable) === selected)) selected = '';
  drawCables();
  stateCallback();
}

function showLevels({ inputs, cables, outputs }: Parameters<Parameters<typeof api.onRoutingLevels>[0]>[0]): void {
  const played = new Map(cables.map(([input, output, level]) => [cableKey({ input, output }), level]));
  for (const [id, card] of inputCards) {
    card.meter.set(inputs[id] ?? 0);
    for (const [output, row] of card.rows) row.volume.meter.set(played.get(cableKey({ input: id, output })) ?? 0);
  }
  for (const [id, card] of outputCards) card.volume.meter.set(outputs[id] ?? 0);
}

function clearLevels(): void {
  showLevels({ inputs: {}, cables: [], outputs: {} });
}

/** What Home shows while routing runs, or null. */
export function getRoutingSummary(): string | null {
  if (!view?.on || view.cables.length === 0) return null;
  const count = (ids: string[], name: string): string => {
    const { size } = new Set(ids);
    return `${size} ${name}${size === 1 ? '' : 's'}`;
  };
  return `${count(view.cables.map(({ input }) => input), 'input')} to ${count(view.cables.map(({ output }) => output), 'output')}`;
}

export function stopRouting(): void {
  act({ type: 'stop' });
}

export function initRouting(onChange: () => void, pcLinkConnected: () => boolean): void {
  stateCallback = onChange;
  isPcLinkConnected = pcLinkConnected;
  api.onRoutingView(render);
  api.onRoutingLevels(showLevels);
  api.onRoutingNotice((text) => showToast(text));
  void api.getRouting().then(render);

  const option = (kind: 'app' | 'mic') => ({ target, name, detail, icon }: RoutingOption): MenuItem => ({
    label: name,
    detail,
    image: icon,
    icon: kind,
    run: () => act({ type: 'add-input', kind, target }),
  });
  const addInput = $('btn-add-input');
  addInput.addEventListener('click', () => openMenu(addInput, 'Add input', [
    { title: 'Apps', items: view!.apps.map(option('app')) },
    { title: 'Microphones', items: view!.microphones.map(option('mic')) },
  ], 'No other apps or microphones'));
  const addOutput = $('btn-add-output');
  addOutput.addEventListener('click', () => openMenu(addOutput, 'Add output', [{
    items: view!.devices.map((device) => ({
      label: device.name,
      detail: device.detail,
      icon: outputIcon(device),
      run: () => act({ type: 'add-output', id: device.target }),
    })),
  }], 'No other outputs'));

  $('btn-routing-toggle').addEventListener('click', () => act({ type: view!.on ? 'stop' : 'start' }));
  $('btn-routing-retry').addEventListener('click', () => act({ type: 'retry' }));
  $('routing-cut').addEventListener('click', disconnectSelected);
  $('view-routing').addEventListener('keydown', (event) => {
    if (!selected || event.target instanceof HTMLInputElement) return;
    if (event.key === 'Delete' || event.key === 'Backspace') disconnectSelected();
    else if (event.key === 'Escape') select('');
    else return;
    event.preventDefault();
  });
  $('view-routing').addEventListener('pointerdown', (event) => {
    if (selected && !(event.target as Element).closest('.route-cable, .route-port, #routing-cut')) select('');
  });

  // Card heights and the window size move the ends of the cables. The board has
  // no size while another view is open, so its size also says when to send levels.
  let shown = false;
  const tellShown = (): void => {
    const visible = $('routing-board').offsetWidth > 0 && !document.hidden;
    if (visible === shown) return;
    shown = visible;
    api.showRouting(shown);
    if (!shown) clearLevels();
  };
  const observer = new ResizeObserver(() => {
    tellShown();
    drawCables();
  });
  for (const id of ['routing-board', 'routing-inputs', 'routing-outputs']) observer.observe($(id));
  document.addEventListener('visibilitychange', tellShown);
}
