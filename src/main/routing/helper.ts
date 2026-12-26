import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { helperPath } from '../pclink/captureHelper';
import { LineReader } from '../pclink/pcm';
import type { RoutingLevels } from '../../routing-types';
import type { PcAudio } from './board';

export type HelperEvent =
  | ({ event: 'devices' } & Pick<PcAudio, 'outputs' | 'microphones' | 'defaultOutput'>)
  | ({ event: 'apps' } & Pick<PcAudio, 'apps'>)
  | { event: 'state'; inputs: { id: string; state: string }[]; outputs: { id: string; state: string }[] }
  | { event: 'volume'; input: string; device: string; volume: number }
  | ({ event: 'levels' } & RoutingLevels)
  | { event: 'pending'; count: number };

/** A helper that stops again within this time does not start a second time. */
const STEADY_MS = 60_000;

/** Keeps the routing part of the capture helper running. */
export class RoutingHelper {
  private child: ChildProcessWithoutNullStreams | null = null;
  private crashedAt = 0;

  constructor(
    private readonly journal: string,
    private readonly onEvent: (event: HelperEvent) => void,
    /** The helper stopped by itself. `again` says that it has been started again. */
    private readonly onCrash: (again: boolean) => void
  ) {}

  get running(): boolean {
    return this.child !== null;
  }

  start(): void {
    if (this.child) return;
    const child = spawn(helperPath(), ['route', '--journal', this.journal, '--ignore', process.execPath], { windowsHide: true });
    this.child = child;
    const lines = new LineReader();
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      if (this.child !== child) return;
      for (const line of lines.push(text)) this.onEvent(JSON.parse(line) as HelperEvent);
    });
    child.stderr.setEncoding('utf8').on('data', (text: string) => console.error('Audio routing:', text.trim()));
    // The helper can end while a command is on its way.
    child.stdin.on('error', () => {});
    const ended = (reason: unknown): void => {
      if (this.child !== child) return;
      this.child = null;
      console.error('Audio routing helper stopped:', reason);
      const again = Date.now() - this.crashedAt > STEADY_MS;
      this.crashedAt = Date.now();
      if (again) this.start();
      this.onCrash(again);
    };
    child.on('error', ended);
    child.on('close', ended);
  }

  send(lines: string[]): void {
    this.child?.stdin.write(`${lines.join('\n')}\n`);
  }

  /** The helper puts every app back before it ends, also after AudioLink has closed. */
  stop(): void {
    const { child } = this;
    this.child = null;
    child?.stdin.end();
  }

  /** The user wants another try. */
  forgive(): void {
    this.crashedAt = 0;
  }
}
