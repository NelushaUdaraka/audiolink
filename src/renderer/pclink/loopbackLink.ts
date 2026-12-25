import { candidateAddress, keepOnlyAddress } from './iceFilter';

export interface LinkStats {
  /** Local addresses the connected pair uses, one per side. */
  addresses: string[];
  roundTripMs: number | null;
  jitterBufferMs: number | null;
  packetsLost: number;
}

/**
 * Sends a stream through a real WebRTC connection back to this PC, using one
 * network adapter only. It exercises the same encoder, network stack, buffer
 * and decoder that a link between two PCs uses.
 */
export class LoopbackLink {
  private readonly sender = new RTCPeerConnection({ iceServers: [] });
  private readonly receiver = new RTCPeerConnection({ iceServers: [] });
  private lastBuffer = { delay: 0, count: 0 };

  async connect(stream: MediaStream, address: string, latencyMs: number): Promise<MediaStream> {
    this.exchangeCandidates(this.sender, this.receiver, address);
    this.exchangeCandidates(this.receiver, this.sender, address);

    const received = new Promise<MediaStream>((resolve) => {
      this.receiver.ontrack = (event) => resolve(event.streams[0]);
    });
    for (const track of stream.getAudioTracks()) this.sender.addTrack(track, stream);

    await this.sender.setLocalDescription(await this.sender.createOffer());
    await this.receiver.setRemoteDescription(this.describe(this.sender, address));
    await this.receiver.setLocalDescription(await this.receiver.createAnswer());
    await this.sender.setRemoteDescription(this.describe(this.receiver, address));
    this.setLatency(latencyMs);

    await this.connected();
    return received;
  }

  setLatency(milliseconds: number): void {
    for (const receiver of this.receiver.getReceivers()) receiver.jitterBufferTarget = milliseconds;
  }

  async stats(): Promise<LinkStats> {
    const result: LinkStats = {
      addresses: await Promise.all([localAddress(this.sender), localAddress(this.receiver)]),
      roundTripMs: null,
      jitterBufferMs: null,
      packetsLost: 0,
    };
    (await this.sender.getStats()).forEach((report) => {
      if (report.type === 'candidate-pair' && report.nominated && report.currentRoundTripTime !== undefined)
        result.roundTripMs = report.currentRoundTripTime * 1000;
    });
    (await this.receiver.getStats()).forEach((report) => {
      if (report.type !== 'inbound-rtp' || report.kind !== 'audio') return;
      result.packetsLost = report.packetsLost ?? 0;
      // The totals cover the whole session, so compare with the last reading.
      const delay = report.jitterBufferDelay ?? 0;
      const count = report.jitterBufferEmittedCount ?? 0;
      if (count > this.lastBuffer.count)
        result.jitterBufferMs = ((delay - this.lastBuffer.delay) / (count - this.lastBuffer.count)) * 1000;
      this.lastBuffer = { delay, count };
    });
    return result;
  }

  close(): void {
    this.sender.close();
    this.receiver.close();
  }

  private describe(from: RTCPeerConnection, address: string): RTCSessionDescriptionInit {
    const { type, sdp } = from.localDescription!;
    return { type, sdp: keepOnlyAddress(sdp, address) };
  }

  private exchangeCandidates(from: RTCPeerConnection, to: RTCPeerConnection, address: string): void {
    const early: RTCIceCandidate[] = [];
    from.onicecandidate = ({ candidate }) => {
      if (!candidate || candidateAddress(candidate.candidate) !== address) return;
      if (to.remoteDescription) void to.addIceCandidate(candidate);
      else early.push(candidate);
    };
    to.addEventListener('signalingstatechange', () => {
      if (!to.remoteDescription) return;
      for (const candidate of early.splice(0)) void to.addIceCandidate(candidate);
    });
  }

  private connected(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('No connection on this network adapter within 10 seconds')),
        10_000
      );
      const check = (): void => {
        if (this.receiver.connectionState !== 'connected') return;
        clearTimeout(timeout);
        resolve();
      };
      this.receiver.addEventListener('connectionstatechange', check);
      check();
    });
  }
}

async function localAddress(connection: RTCPeerConnection): Promise<string> {
  const reports = await connection.getStats();
  let candidateId = '';
  reports.forEach((report) => {
    if (report.type === 'candidate-pair' && report.nominated && report.state === 'succeeded')
      candidateId = report.localCandidateId;
  });
  return (reports as unknown as Map<string, { address?: string }>).get(candidateId)?.address ?? 'unknown';
}
