export interface DropdownOption {
  value: string;
  label: string;
  /** Image URL shown before the label. */
  image?: string;
  /** Icon shown when there is no image, instead of the one of the dropdown. */
  icon?: string;
  /** Heading above the first option of a group. */
  group?: string;
}

/**
 * A select with icons, which the native element cannot show. It follows the
 * ARIA "select-only combobox" pattern.
 */
export class Dropdown {
  private readonly button: HTMLButtonElement;
  private readonly list: HTMLUListElement;
  private options: DropdownOption[] = [];
  private value = '';
  private active = -1;
  private typed = '';
  private typedAt = 0;

  constructor(
    root: HTMLElement,
    private readonly icon: string,
    private readonly onSelect: (value: string) => void,
    private readonly onOpen: () => void = () => {}
  ) {
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = 'dropdown-button';
    this.button.setAttribute('role', 'combobox');
    this.button.setAttribute('aria-haspopup', 'listbox');
    this.button.setAttribute('aria-labelledby', `${root.dataset.label} ${root.id}-value`);
    this.button.setAttribute('aria-controls', `${root.id}-list`);
    this.list = document.createElement('ul');
    this.list.id = `${root.id}-list`;
    this.list.className = 'dropdown-list';
    this.list.setAttribute('role', 'listbox');
    this.list.setAttribute('aria-labelledby', root.dataset.label!);
    this.list.popover = 'manual';
    root.append(this.button, this.list);

    this.button.addEventListener('click', () => (this.isOpen ? this.close() : this.open()));
    this.button.addEventListener('keydown', (event) => this.onKey(event));
    this.button.addEventListener('blur', () => this.close());
    // Keep focus on the button, so a click on an option is not a blur.
    this.list.addEventListener('mousedown', (event) => event.preventDefault());
    this.list.addEventListener('click', (event) => {
      const item = (event.target as HTMLElement).closest('li');
      if (item) this.select(this.items().indexOf(item));
    });
    window.addEventListener('resize', () => this.close());
    this.close();
  }

  /** `label` names a chosen value that is not in the list right now. */
  update(options: DropdownOption[], value: string, label: string, disabled: boolean): void {
    this.options = options;
    this.value = value;
    const chosen = options.find((option) => option.value === value) ?? { value, label };
    this.button.replaceChildren(...this.content(chosen, `${this.list.id.replace(/-list$/, '')}-value`));
    this.button.title = chosen.label;
    this.button.disabled = disabled;
    if (disabled) this.close();
    if (this.isOpen) this.render();
  }

  private get isOpen(): boolean {
    return this.list.matches(':popover-open');
  }

  private content(option: DropdownOption, labelId?: string): Node[] {
    const image = document.createElement(option.image ? 'img' : 'span');
    image.className = 'dropdown-icon';
    image.setAttribute('aria-hidden', 'true');
    if (image instanceof HTMLImageElement) image.src = option.image!;
    else image.innerHTML = option.icon ?? this.icon;
    const label = document.createElement('span');
    label.className = 'dropdown-label';
    label.textContent = option.label;
    if (labelId) label.id = labelId;
    return [image, label];
  }

  private open(): void {
    this.onOpen();
    const box = this.button.getBoundingClientRect();
    const below = window.innerHeight - box.bottom - 12;
    const above = box.top - 12;
    const up = below < 140 && above > below;
    Object.assign(this.list.style, {
      left: `${box.left}px`,
      width: `${box.width}px`,
      maxHeight: `${Math.min(280, up ? above : below)}px`,
      top: up ? 'auto' : `${box.bottom + 4}px`,
      bottom: up ? `${window.innerHeight - box.top + 4}px` : 'auto',
    });
    this.list.showPopover();
    this.button.setAttribute('aria-expanded', 'true');
    this.active = Math.max(0, this.options.findIndex(({ value }) => value === this.value));
    this.render();
  }

  private close(): void {
    if (this.isOpen) this.list.hidePopover();
    this.button.setAttribute('aria-expanded', 'false');
    this.button.removeAttribute('aria-activedescendant');
  }

  /** The options in the list, without the headings. */
  private items(): HTMLLIElement[] {
    return [...this.list.querySelectorAll<HTMLLIElement>('li[role=option]')];
  }

  private render(): void {
    this.active = Math.min(this.active, this.options.length - 1);
    this.list.replaceChildren(
      ...this.options.flatMap((option, index) => {
        const item = document.createElement('li');
        item.id = `${this.list.id}-${index}`;
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(option.value === this.value));
        item.append(...this.content(option));
        if (!option.group || option.group === this.options[index - 1]?.group) return [item];
        const heading = document.createElement('li');
        heading.className = 'dropdown-group';
        heading.setAttribute('role', 'presentation');
        heading.textContent = option.group;
        return [heading, item];
      })
    );
    this.highlight(this.active);
  }

  private highlight(index: number): void {
    const items = this.items();
    items[this.active]?.classList.remove('active');
    this.active = index;
    const item = items[index];
    if (!item) return;
    item.classList.add('active');
    item.scrollIntoView({ block: 'nearest' });
    this.button.setAttribute('aria-activedescendant', item.id);
  }

  private select(index: number): void {
    const option = this.options[index];
    this.close();
    if (option && option.value !== this.value) this.onSelect(option.value);
  }

  private onKey(event: KeyboardEvent): void {
    const last = this.options.length - 1;
    const steps: Record<string, number> = {
      ArrowDown: Math.min(last, this.active + 1),
      ArrowUp: Math.max(0, this.active - 1),
      Home: 0,
      End: last,
    };
    if (!this.isOpen) {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      this.open();
    } else if (event.key in steps) {
      this.highlight(steps[event.key]);
    } else if (event.key === 'Enter' || event.key === ' ') {
      this.select(this.active);
    } else if (event.key === 'Escape') {
      this.close();
    } else if (event.key.length === 1 && !event.ctrlKey && !event.altKey) {
      if (event.timeStamp - this.typedAt > 800) this.typed = '';
      this.typedAt = event.timeStamp;
      this.typed += event.key.toLowerCase();
      const match = this.options.findIndex(({ label }) => label.toLowerCase().startsWith(this.typed));
      if (match >= 0) this.highlight(match);
    } else {
      return;
    }
    event.preventDefault();
  }
}
