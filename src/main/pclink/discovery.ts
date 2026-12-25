import dgram from 'node:dgram';
import { fields, portNumber, text } from './messages.ts';
import type { NetworkAdapter, Peer } from '../../pclink-types.ts';

const GROUP = '239.255.255.250';
const APP = 'audiolink-pc-link';
const ANNOUNCE_MS = 2000;
const FORGET_MS = 7000;

export interface DiscoveryEvents {
  onPeers: (peers: Peer[]) => void;
  onError: (error: Error) => void;
}

/** Announces this PC on one network adapter and lists the others it hears. */
export class Discovery {
  private socket: dgram.Socket | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly peers = new Map<string, Peer & { seen: number }>();
  private readonly events: DiscoveryEvents;

  constructor(events: DiscoveryEvents) {
    this.events = events;
  }

  start(self: { id: string; name: string; port: number }, adapter: NetworkAdapter, port: number): void {
    this.stop();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.socket = socket;
    socket.on('error', (err) => {
      if (this.socket !== socket) return;
      this.stop();
      this.events.onError(err);
    });
    socket.on('message', (data, from) => this.receive(data, from.address, self.id));
    socket.bind(port, () => {
      if (this.socket !== socket) return;
      try {
        socket.setMulticastInterface(adapter.address);
        socket.addMembership(GROUP, adapter.address);
      } catch (err) {
        socket.emit('error', err as Error);
        return;
      }
      const announcement = JSON.stringify({ app: APP, id: self.id, name: self.name, port: self.port });
      const announce = (): void => {
        // Sending fails for a moment while a network comes up; the next try works.
        socket.send(announcement, port, GROUP, () => {});
        this.dropSilentPeers();
      };
      announce();
      this.timer = setInterval(announce, ANNOUNCE_MS);
    });
  }

  stop(): void {
    clearInterval(this.timer);
    const { socket } = this;
    this.socket = null;
    socket?.close();
    if (this.peers.size > 0) {
      this.peers.clear();
      this.events.onPeers([]);
    }
  }

  private receive(data: Buffer, address: string, ownId: string): void {
    let message: Record<string, unknown> | null;
    try {
      message = fields(JSON.parse(data.toString('utf8')));
    } catch {
      return;
    }
    const id = text(message?.id, 64);
    const name = text(message?.name, 64);
    const port = portNumber(message?.port);
    if (message?.app !== APP || !id || !name || port === null || id === ownId) return;
    const known = this.peers.get(id);
    this.peers.set(id, { id, name, address, port, seen: Date.now() });
    if (known?.name !== name || known.address !== address || known.port !== port) this.publish();
  }

  private dropSilentPeers(): void {
    let changed = false;
    for (const [id, peer] of this.peers) {
      if (Date.now() - peer.seen > FORGET_MS) changed = this.peers.delete(id);
    }
    if (changed) this.publish();
  }

  private publish(): void {
    this.events.onPeers([...this.peers.values()].map(({ id, name, address, port }) => ({ id, name, address, port })));
  }
}
