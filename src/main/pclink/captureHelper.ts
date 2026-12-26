import { app } from 'electron';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { FrameAligner, LineReader } from './pcm';
import type { CallState, CaptureStatus, CaptureTarget, OpenApp, SourceDevice } from '../../pclink-types';

export function helperPath(): string {
  if (process.env.AUDIOLINK_CAPTURE_HELPER) return process.env.AUDIOLINK_CAPTURE_HELPER;
  const folder = app.isPackaged
    ? path.join(process.resourcesPath, 'capture-helper')
    : path.join(app.getAppPath(), 'native/capture-helper/bin');
  return path.join(folder, 'capture-helper.exe');
}

async function ask<T>(command: string): Promise<T> {
  const { stdout } = await promisify(execFile)(helperPath(), [command], {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
  });
  return JSON.parse(stdout) as T;
}

/** The connected output and input devices. */
export function listSourceDevices(): Promise<SourceDevice[]> {
  return ask<SourceDevice[]>('devices');
}

/** Open app windows, without AudioLink's own. */
export async function listOpenApps(): Promise<OpenApp[]> {
  return (await ask<OpenApp[]>('list')).filter((entry) => entry.pid !== process.pid);
}

function start(args: string[]): ChildProcessWithoutNullStreams {
  return spawn(helperPath(), args, { windowsHide: true });
}

/**
 * Captures one audio source at a time. PCM arrives as 48 kHz stereo signed
 * 16-bit little-endian, always in whole frames.
 */
export class AppCapture {
  private capture: ChildProcessWithoutNullStreams | null = null;
  private watcher: ChildProcessWithoutNullStreams | null = null;

  constructor(
    private readonly onPcm: (chunk: Uint8Array) => void,
    private readonly onStatus: (status: CaptureStatus) => void
  ) {}

  start(source: CaptureTarget): void {
    this.stop();
    if (source.kind === 'all') {
      // Leaving out our own process tree keeps received audio from echoing back.
      this.captureProcess(process.pid, 'exclude');
    } else if (source.kind === 'app') {
      this.captureProcess(source.pid, 'include');
    } else if (source.kind === 'device') {
      this.run(['--device', source.id]);
    } else {
      this.followForeground();
    }
  }

  stop(): void {
    this.endCapture();
    const { watcher } = this;
    this.watcher = null;
    watcher?.kill();
  }

  private endCapture(): void {
    const { capture } = this;
    this.capture = null;
    capture?.kill();
  }

  private followForeground(): void {
    const child = start(['foreground', '--ignore-pid', String(process.pid)]);
    this.watcher = child;
    const lines = new LineReader();
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      if (this.watcher !== child) return;
      for (const line of lines.push(text)) {
        const next = JSON.parse(line) as OpenApp;
        this.endCapture();
        this.captureProcess(next.pid, 'include', next.title);
      }
    });
    child.on('error', (err) => this.fail(child, err.message));
    child.on('exit', (code) => {
      if (code !== 0) this.fail(child, `foreground watcher exited with code ${code}`);
    });
  }

  private captureProcess(pid: number, mode: 'include' | 'exclude', title?: string): void {
    this.run(['--pid', String(pid), '--mode', mode], title);
  }

  private run(target: string[], title?: string): void {
    const child = start(['capture', ...target]);
    this.capture = child;
    const aligner = new FrameAligner();
    const lines = new LineReader();
    let reported = false;

    child.stdout.on('data', (chunk: Buffer) => {
      if (this.capture !== child) return;
      const whole = aligner.push(chunk);
      if (whole.length > 0) this.onPcm(whole);
    });
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      if (this.capture !== child) return;
      for (const line of lines.push(text)) {
        const event = JSON.parse(line) as { event: string; state?: CallState; step?: string; hresult?: string };
        if (event.event === 'started') {
          this.onStatus({ state: 'capturing', title });
        } else if (event.event === 'calls' && event.state) {
          this.onStatus({ state: 'calls', calls: event.state });
        } else if (event.event === 'target-exited') {
          reported = true;
          this.onStatus({ state: 'source-gone' });
        } else if (event.event === 'error') {
          reported = true;
          this.onStatus({ state: 'error', message: `${event.step} failed (${event.hresult})` });
        }
      }
    });
    child.on('error', (err) => this.fail(child, err.message));
    // 'close' comes after the last stderr line, so a reported cause wins.
    child.on('close', (code) => {
      if (code !== 0 && !reported) this.fail(child, `capture helper exited with code ${code}`);
    });
  }

  private fail(child: ChildProcessWithoutNullStreams, message: string): void {
    if (this.capture !== child && this.watcher !== child) return; // stopped on purpose
    this.stop();
    this.onStatus({ state: 'error', message });
  }
}
