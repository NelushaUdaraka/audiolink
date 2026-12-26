import { app } from 'electron';
import { AppCapture, listOpenApps } from './captureHelper';
import type { AppOption, CallState, OpenApp, SourceChoice } from '../../pclink-types';

const LOOK_AGAIN_MS = 2000;

const CALL_NOTICES: Record<CallState, string> = {
  none: '',
  sent: '',
  muted: "Unmute the Gaming PC's speakers to send the call. A low volume is fine (PL-204).",
  shared: 'Play the microphone on another device than the call to send the call (PL-205).',
  app: 'Windows hides the call audio of a single app. Choose All audio to send it (PL-206).',
};

/** Keeps the chosen source captured, also when its app closes and reopens. */
export class SourceCapture {
  private choice: SourceChoice | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private notice = '';
  private readonly capture: AppCapture;

  constructor(
    onPcm: (chunk: Uint8Array) => void,
    private readonly onNoticeChange: (notice: string) => void
  ) {
    this.capture = new AppCapture(onPcm, (status) => {
      if (status.state === 'capturing') this.onNotice('');
      else if (status.state === 'calls') this.onNotice(CALL_NOTICES[status.calls]);
      else if (status.state === 'app-closed') {
        if (this.choice?.kind === 'app') void this.captureApp(this.choice);
      } else {
        console.error('PC Link capture:', status.message);
        this.onNotice('This audio cannot be captured (PL-201). Some protected games block it; try All audio.');
      }
    });
  }

  start(choice: SourceChoice): void {
    this.stop();
    this.choice = choice;
    if (choice.kind === 'app') void this.captureApp(choice);
    else this.capture.start(choice);
  }

  stop(): void {
    this.choice = null;
    clearTimeout(this.timer);
    this.capture.stop();
    this.onNotice('');
  }

  private onNotice(notice: string): void {
    if (notice === this.notice) return;
    this.notice = notice;
    this.onNoticeChange(notice);
  }

  private async captureApp(choice: SourceChoice & { kind: 'app' }): Promise<void> {
    const open = findApp(await listOpenApps().catch(() => []), choice);
    if (this.choice !== choice) return; // changed while the list was loading
    if (open) {
      this.capture.start({ kind: 'app', pid: open.pid });
      return;
    }
    this.onNotice('Waiting for app');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.captureApp(choice), LOOK_AGAIN_MS);
  }
}

/** Titles change while an app runs, so the program matters most. */
function findApp(apps: OpenApp[], { path, title }: { path: string; title: string }): OpenApp | undefined {
  const sameProgram = apps.filter((entry) => entry.path === path);
  const sameTitle = sameProgram.find((entry) => entry.title === title);
  return sameTitle ?? (path === '' ? undefined : sameProgram[0]);
}

const icons = new Map<string, string>();

async function appIcon(path: string): Promise<string> {
  if (path === '') return '';
  let icon = icons.get(path);
  if (icon === undefined) {
    icon = await app.getFileIcon(path, { size: 'normal' }).then(
      (image) => (image.isEmpty() ? '' : image.resize({ width: 32, height: 32 }).toDataURL()),
      () => ''
    );
    icons.set(path, icon);
  }
  return icon;
}

/** One entry for each open window, with its program's icon. */
export async function listAppOptions(): Promise<AppOption[]> {
  const apps = await listOpenApps();
  return Promise.all(apps.map(async ({ path, title }) => ({ path, title, icon: await appIcon(path) })));
}
