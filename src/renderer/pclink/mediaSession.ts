import workletUrl from './pcmWorklet.ts?worker&url';
import { candidateAddress, keepOnlyAddress } from './iceFilter';
import { describeIncoming } from './opus';
import { PCM_PORT_MESSAGE, type MediaSignal, type Role } from '../../pclink-types';

const CONNECT_TIMEOUT_MS = 10_000;

/**
 * Most packets of 10 ms that may wait to be played, the lowest that Chromium
 * accepts. After a longer stall on the other PC it drops the late sound.
 * Otherwise the delay would grow by the whole stall and take seconds to come
 * back. Chromium only knows this option when the page has
 * the RtcAudioJitterBufferMaxPackets feature; see page.ts.
 */
const MOST_WAITING_PACKETS = 20;

export interface SessionOptions {
  session: number;
  role: Role;
  initiator: boolean;
  /** Only this address is offered to the other PC. */
  selfAddress: string;
  latencyMs: number;
  /** Where received audio plays; null keeps it silent. */
  sinkId: string | null;
  micId: string;
  send: (signal: MediaSignal) => void;
  openAudioPort: () => void;
  onConnected: () => void;
  onFailed: () => void;
  onMicError: (failed: boolean) => void;
}

export interface SessionStats {
  pingMs: number;
  bufferMs: number;
  lossPercent: number;
}

/** One two-way audio connection. A role swap or reconnect makes a new one. */
export class MediaSession {
  private readonly options: SessionOptions;
  private readonly connection = new RTCPeerConnection({
    iceServers: [],
    rtcAudioJitterBufferMaxPackets: MOST_WAITING_PACKETS,
  } as RTCConfiguration);
  private readonly cleanup: (() => void)[] = [];
  private readonly earlyCandidates: RTCIceCandidateInit[] = [];
  private sender: RTCRtpSender | null = null;
  private outgoing: MediaStreamTrack | null = null;
  private playback: AudioContext | null = null;
  private playbackSource: MediaStreamAudioSourceNode | null = null;
  private sinkId: string | null;
  private micRequest = 0;
  private closed = false;
  private last = { delay: 0, emitted: 0, received: 0, lost: 0 };

  constructor(options: SessionOptions) {
    this.options = options;
    this.sinkId = options.sinkId;
    const { connection } = this;
    const { session, selfAddress, send } = options;
    connection.onicecandidate = ({ candidate }) => {
      if (!candidate || candidateAddress(candidate.candidate) !== selfAddress) return;
      const { sdpMid, sdpMLineIndex } = candidate;
      send({ kind: 'candidate', session, candidate: candidate.candidate, sdpMid, sdpMLineIndex });
    };
    connection.ontrack = ({ track, receiver }) => {
      receiver.jitterBufferTarget = options.latencyMs;
      this.play(new MediaStream([track]));
    };
    const timeout = setTimeout(() => this.fail(), CONNECT_TIMEOUT_MS);
    this.cleanup.push(() => clearTimeout(timeout));
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === 'connected') {
        clearTimeout(timeout);
        options.onConnected();
      } else if (connection.connectionState === 'failed') this.fail();
    };
    if (options.role === 'gaming') void this.sendGameAudio().catch(() => this.fail());
    else void this.setMic(options.micId);
  }

  get id(): number {
    return this.options.session;
  }

  async offer(): Promise<void> {
    const transceiver = this.connection.addTransceiver('audio', { direction: 'sendrecv' });
    this.useSender(transceiver.sender);
    await this.describe(await this.connection.createOffer());
  }

  async receive(signal: MediaSignal): Promise<void> {
    if (signal.kind === 'restart' || signal.session !== this.id || this.closed) return;
    if (signal.kind === 'candidate') {
      const { candidate, sdpMid, sdpMLineIndex } = signal;
      const init = { candidate, sdpMid, sdpMLineIndex };
      if (this.connection.remoteDescription) await this.connection.addIceCandidate(init);
      else this.earlyCandidates.push(init);
      return;
    }
    await this.connection.setRemoteDescription({ type: signal.type, sdp: signal.sdp });
    for (const candidate of this.earlyCandidates.splice(0)) await this.connection.addIceCandidate(candidate);
    if (signal.type === 'offer') {
      const [transceiver] = this.connection.getTransceivers();
      transceiver.direction = 'sendrecv';
      this.useSender(transceiver.sender);
      await this.describe(await this.connection.createAnswer());
    }
  }

  setLatency(milliseconds: number): void {
    for (const receiver of this.connection.getReceivers()) receiver.jitterBufferTarget = milliseconds;
  }

  async setSink(sinkId: string | null): Promise<void> {
    if (sinkId === this.sinkId) return;
    this.sinkId = sinkId;
    await this.route();
  }

  /** Switches the microphone without interrupting the connection. */
  async setMic(deviceId: string): Promise<void> {
    const request = ++this.micRequest;
    let track: MediaStreamTrack | null = null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId === '' ? undefined : { exact: deviceId },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      [track] = stream.getAudioTracks();
    } catch (err) {
      console.error('PC Link microphone:', err);
    }
    if (this.closed || request !== this.micRequest) {
      track?.stop();
      return;
    }
    this.options.onMicError(track === null);
    const previous = this.outgoing;
    this.outgoing = track;
    await this.sender?.replaceTrack(track);
    previous?.stop();
  }

  async stats(): Promise<SessionStats | null> {
    if (this.connection.connectionState !== 'connected') return null;
    const stats: SessionStats = { pingMs: 0, bufferMs: 0, lossPercent: 0 };
    (await this.connection.getStats()).forEach((report) => {
      if (report.type === 'candidate-pair' && report.nominated) {
        stats.pingMs = (report.currentRoundTripTime ?? 0) * 1000;
      } else if (report.type === 'inbound-rtp' && report.kind === 'audio') {
        const now = {
          delay: report.jitterBufferDelay ?? 0,
          emitted: report.jitterBufferEmittedCount ?? 0,
          received: report.packetsReceived ?? 0,
          lost: report.packetsLost ?? 0,
        };
        // Totals cover the whole session, so compare with the last reading.
        const emitted = now.emitted - this.last.emitted;
        const lost = Math.max(0, now.lost - this.last.lost);
        const packets = now.received - this.last.received + lost;
        if (emitted > 0) stats.bufferMs = ((now.delay - this.last.delay) / emitted) * 1000;
        if (packets > 0) stats.lossPercent = (lost / packets) * 100;
        this.last = now;
      }
    });
    return stats;
  }

  close(): void {
    this.closed = true;
    for (const step of this.cleanup.splice(0)) step();
    this.outgoing?.stop();
    this.connection.close();
    void this.playback?.close();
  }

  private fail(): void {
    if (!this.closed) this.options.onFailed();
  }

  private useSender(sender: RTCRtpSender): void {
    this.sender = sender;
    if (this.outgoing) void sender.replaceTrack(this.outgoing);
  }

  private async describe(description: RTCSessionDescriptionInit): Promise<void> {
    const incoming = this.options.role === 'gaming' ? 'mic' : 'game';
    const sdp = describeIncoming(description.sdp ?? '', incoming);
    await this.connection.setLocalDescription({ type: description.type, sdp });
    this.options.send({
      kind: 'description',
      session: this.id,
      type: description.type as 'offer' | 'answer',
      sdp: keepOnlyAddress(sdp, this.options.selfAddress),
    });
  }

  private async sendGameAudio(): Promise<void> {
    const context = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
    this.cleanup.push(() => void context.close());
    await context.audioWorklet.addModule(workletUrl);
    if (this.closed) return;
    const pcm = new AudioWorkletNode(context, 'pcm-source', { numberOfInputs: 0, outputChannelCount: [2] });
    const destination = context.createMediaStreamDestination();
    pcm.connect(destination);

    const receivePort = (event: MessageEvent): void => {
      if (event.source !== window || event.data !== PCM_PORT_MESSAGE) return;
      window.removeEventListener('message', receivePort);
      const [port] = event.ports;
      pcm.port.postMessage(port, [port]);
    };
    window.addEventListener('message', receivePort);
    this.cleanup.push(() => window.removeEventListener('message', receivePort));
    this.options.openAudioPort();

    [this.outgoing] = destination.stream.getAudioTracks();
    await this.sender?.replaceTrack(this.outgoing);
  }

  private play(stream: MediaStream): void {
    // Chromium only decodes a remote stream that a media element also plays.
    const element = new Audio();
    element.srcObject = stream;
    element.muted = true;
    void element.play().catch(() => {});
    this.cleanup.push(() => { element.srcObject = null; });
    this.playback = new AudioContext({ latencyHint: 'interactive' });
    this.playbackSource = this.playback.createMediaStreamSource(stream);
    void this.route();
  }

  private async route(): Promise<void> {
    const { playback, playbackSource, sinkId } = this;
    if (!playback || !playbackSource) return;
    playbackSource.disconnect();
    if (sinkId === null) return;
    try {
      await (playback as AudioContext & { setSinkId: (id: string) => Promise<void> }).setSinkId(sinkId);
    } catch (err) {
      console.error('PC Link output:', err); // unplugged; a device change follows
      return;
    }
    if (!this.closed && this.sinkId === sinkId) playbackSource.connect(playback.destination);
  }
}
