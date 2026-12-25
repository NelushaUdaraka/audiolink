import { MediaSession, type SessionStats } from './mediaSession';
import type { DeviceOption, LocalReport, MediaSignal, PcLinkAPI, PcLinkView } from '../../pclink-types';

const RETRY_MS = 1500;
const VIRTUAL_SPEAKER = 'CABLE Input';
const VIRTUAL_MIC = 'CABLE Output';

export interface EngineStatus {
  audioConnected: boolean;
  /** The audio connection failed at least once since the PCs connected. */
  failing: boolean;
  stats: SessionStats | null;
}

/** Runs the audio that the current view asks for. */
export class AudioEngine {
  private readonly api: PcLinkAPI;
  private readonly onStatus: (status: EngineStatus) => void;
  private view: PcLinkView | null = null;
  private session: MediaSession | null = null;
  /** Role that the current session serves; empty while there is none. */
  private sessionRole = '';
  private status: EngineStatus = { audioConnected: false, failing: false, stats: null };
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private outputs: DeviceOption[] = [];
  private mics: DeviceOption[] = [];
  private virtualSpeaker: string | null = null;
  private activeMic: string | null = null;
  private micFailed = false;
  private reported = '';

  constructor(api: PcLinkAPI, onStatus: (status: EngineStatus) => void) {
    this.api = api;
    this.onStatus = onStatus;
    api.onSignal((signal) => void this.receive(signal));
    navigator.mediaDevices.addEventListener('devicechange', () => void this.refreshDevices());
    setInterval(() => void this.readStats(), 1000);
  }

  update(view: PcLinkView): void {
    this.view = view;
    // The other PC's info arrives after the roles are settled.
    const role = view.phase === 'connected' && view.remote ? view.role : '';
    if (role !== this.sessionRole) {
      this.sessionRole = role;
      this.endSession();
      this.setStatus({ audioConnected: false, failing: false, stats: null });
      if (role !== '' && view.initiator) this.call();
    }
    this.session?.setLatency(view.latencyMs);
    this.applyDevices();
  }

  async refreshDevices(): Promise<void> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const list = (kind: MediaDeviceKind): DeviceOption[] =>
      devices
        .filter((device) => device.kind === kind && device.deviceId !== '' && device.deviceId !== 'communications')
        .map(({ deviceId, label }) => ({ id: deviceId, label: label || 'Unnamed device' }));
    this.outputs = list('audiooutput');
    this.mics = list('audioinput');
    this.virtualSpeaker = this.outputs.find(({ label }) => label.startsWith(VIRTUAL_SPEAKER))?.id ?? null;
    this.applyDevices();
  }

  private call(): void {
    const session = this.startSession(Date.now());
    session.offer().catch((err) => this.failed(session, err));
  }

  private async receive(signal: MediaSignal): Promise<void> {
    if (signal.kind === 'restart') {
      if (this.view?.initiator && this.sessionRole !== '') this.retrySoon();
      return;
    }
    // Every offer starts over, so both PCs always use the same session.
    if (signal.kind === 'description' && signal.type === 'offer') {
      if (this.view?.initiator || this.sessionRole === '') return;
      this.startSession(signal.session);
    }
    const { session } = this;
    try {
      await session?.receive(signal);
    } catch (err) {
      if (session) this.failed(session, err);
    }
  }

  private startSession(id: number): MediaSession {
    this.endSession();
    const view = this.view!;
    const sinkId = this.wantedSink();
    this.activeMic = view.role === 'streaming' ? this.wantedMic() : null;
    const session: MediaSession = new MediaSession({
      session: id,
      role: view.role,
      initiator: view.initiator,
      selfAddress: view.selfAddress,
      latencyMs: view.latencyMs,
      sinkId,
      micId: this.activeMic ?? '',
      send: (signal) => this.api.sendSignal(signal),
      openAudioPort: () => this.api.openAudioPort(),
      onConnected: () => this.setStatus({ ...this.status, audioConnected: true, failing: false }),
      onFailed: () => this.failed(session),
      onMicError: (failed) => {
        this.micFailed = failed;
        this.report();
      },
    });
    this.session = session;
    return session;
  }

  private endSession(): void {
    clearTimeout(this.retryTimer);
    this.session?.close();
    this.session = null;
    this.activeMic = null;
  }

  private failed(session: MediaSession, err?: unknown): void {
    if (this.session !== session) return;
    if (err) console.error('PC Link audio connection:', err);
    this.setStatus({ audioConnected: false, failing: true, stats: null });
    if (this.view?.initiator) this.retrySoon();
    else this.api.sendSignal({ kind: 'restart' });
  }

  private retrySoon(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (this.sessionRole !== '') this.call();
    }, RETRY_MS);
  }

  // ─── Devices ────────────────────────────────────────────────────────────────

  /** Falls back to the Windows default while the chosen device is missing. */
  private wantedSink(): string | null {
    if (this.view?.role === 'gaming') return this.virtualSpeaker;
    const chosen = this.view?.local.outputId ?? '';
    return chosen !== 'default' && this.outputs.some(({ id }) => id === chosen) ? chosen : '';
  }

  private wantedMic(): string {
    const chosen = this.view?.local.micId ?? '';
    return chosen !== 'default' && this.mics.some(({ id }) => id === chosen) ? chosen : '';
  }

  private applyDevices(): void {
    if (this.session && this.view) {
      void this.session.setSink(this.wantedSink());
      const mic = this.wantedMic();
      if (this.view.role === 'streaming' && mic !== this.activeMic) {
        this.activeMic = mic;
        void this.session.setMic(mic);
      }
    }
    this.report();
  }

  private report(): void {
    const { local } = this.view ?? {};
    const missing = (chosen: string | undefined, options: DeviceOption[]): boolean =>
      Boolean(chosen) && options.length > 0 && !options.some(({ id }) => id === chosen);
    const report: LocalReport = {
      outputs: this.outputs,
      mics: this.mics.filter(({ label }) => !label.includes(VIRTUAL_MIC)),
      virtualMic: this.virtualSpeaker
        ? (this.mics.find(({ label }) => label.startsWith(VIRTUAL_MIC))?.label ?? VIRTUAL_MIC)
        : '',
      outputNotice: missing(local?.outputId, this.outputs) ? 'Device not found. Using the default.' : '',
      micNotice: this.micFailed
        ? 'The microphone cannot be opened (PL-301).'
        : missing(local?.micId, this.mics)
          ? 'Device not found. Using the default.'
          : '',
    };
    const key = JSON.stringify(report);
    if (key === this.reported) return;
    this.reported = key;
    this.api.report(report);
  }

  private async readStats(): Promise<void> {
    const { session } = this;
    const stats = await session?.stats().catch(() => null);
    if (session && session === this.session && stats) this.setStatus({ ...this.status, stats });
  }

  private setStatus(status: EngineStatus): void {
    this.status = status;
    this.onStatus(status);
  }
}
