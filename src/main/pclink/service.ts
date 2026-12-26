import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { pickAdapter } from './adapters.ts';
import { Discovery } from './discovery.ts';
import { Link, type LinkFailure, type PeerIdentity } from './link.ts';
import type { LinkMessage } from './messages.ts';
import {
  DEFAULT_LINK_PORT,
  type LinkError,
  type LocalReport,
  type LocalSettings,
  type MediaSignal,
  type NetworkAdapter,
  type PairedPc,
  type PcChoices,
  type PcInfo,
  type PcLinkSettings,
  type PcLinkView,
  type Peer,
  type Phase,
  type Role,
} from '../../pclink-types.ts';

const RETRY_MS = [500, 1000, 2000, 3000, 5000];
/** How long the PC that was called keeps showing "Reconnecting". */
const WAIT_FOR_CALLER_MS = 60_000;
const ADAPTER_CHECK_MS = 2000;

export interface ServiceOptions {
  name: string;
  version: string;
  settings: PcLinkSettings;
  save: (settings: PcLinkSettings) => void;
  listAdapters: () => NetworkAdapter[];
  /** The view changed; read it with `view()`. */
  onChange: () => void;
  onSignal: (signal: MediaSignal) => void;
  onRefreshApps: () => void;
  /** False while nobody can see a question on this PC. */
  canAsk: () => boolean;
}

const FAILURES: Record<Exclude<LinkFailure, 'bye' | 'lost'>, LinkError> = {
  'no-answer': {
    code: 'PL-102',
    message: 'The other PC did not answer. Open PC Link there, and allow AudioLink in Windows Firewall on both PCs.',
  },
  version: { code: 'PL-103', message: 'The two PCs have different PC Link versions. Update AudioLink on both.' },
  declined: { code: 'PL-104', message: 'The other PC did not allow the connection.' },
  busy: { code: 'PL-105', message: 'The other PC is already connected to another PC.' },
  'not-paired': { code: 'PL-106', message: 'The PCs are no longer paired. Press Connect to pair them again.' },
  'bad-key': {
    code: 'PL-107',
    message: 'The saved pairing does not match. Remove this PC in Settings on both PCs, then connect again.',
  },
};

const otherRole = (role: Role): Role => (role === 'gaming' ? 'streaming' : 'gaming');

const lastPc = ({ paired, lastPeerId }: PcLinkSettings): PairedPc | undefined =>
  paired.find(({ id }) => id === lastPeerId);

/**
 * PC Link then runs from the start of AudioLink until it quits, also without a
 * link. Otherwise the other PC could not connect when it starts later.
 */
export const runsInBackground = (settings: PcLinkSettings): boolean =>
  settings.connectAtStart && lastPc(settings) !== undefined;

/** Finds the other PC, keeps the link up and holds the settings of both PCs. */
export class PcLinkService {
  private readonly options: ServiceOptions;
  private readonly settings: PcLinkSettings;
  private readonly discovery: Discovery;
  private server: WebSocketServer | null = null;
  private adapter: NetworkAdapter | null = null;
  private listenPort = 0;
  private adapterTimer: ReturnType<typeof setInterval> | undefined;
  private peers: Peer[] = [];

  private phase: Phase = 'idle';
  private error: LinkError | null = null;
  private link: Link | null = null;
  /** Links that have not finished their handshake. */
  private readonly pending = new Set<Link>();
  private outgoing: Link | null = null;
  private initiator = false;
  private remotePeer: PeerIdentity | null = null;
  private remoteAddress = '';
  private remoteInfo: PcInfo | null = null;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private question: { name: string; answer: (allow: boolean) => void } | null = null;
  private info: PcInfo;
  private running = false;

  constructor(options: ServiceOptions) {
    this.options = options;
    this.settings = options.settings;
    this.discovery = new Discovery({
      onPeers: (peers) => {
        this.peers = peers;
        options.onChange();
      },
      onError: (err) => {
        console.error('PC Link discovery failed:', err.message);
        this.fail({
          code: 'PL-101',
          message: `Searching for PCs does not work on port ${this.settings.discoveryPort}. Choose another port in Settings on both PCs.`,
        });
      },
    });
    const { source, outputId, micId, micOutputId } = this.settings;
    this.info = {
      source, outputId, micId, micOutputId,
      apps: [], sourceDevices: [], outputs: [], mics: [],
      virtualMic: '', sourceNotice: '', outputNotice: '', micNotice: '',
    };
  }

  // ─── Lifecycle ──────────────────────────────────────────────────────────────

  start(): void {
    this.running = true;
    this.openNetwork();
    this.adapterTimer = setInterval(() => {
      const adapter = this.currentAdapter();
      if (adapter?.address !== this.adapter?.address) this.restartNetwork();
    }, ADAPTER_CHECK_MS);
    const last = lastPc(this.settings);
    if (this.settings.connectAtStart && last) this.reconnectTo(last);
  }

  /** Stops without a goodbye, so the other PC waits for this one to return. */
  stop(): void {
    this.running = false;
    clearInterval(this.adapterTimer);
    this.dropLinks();
    this.closeNetwork();
    this.reset();
  }

  /** Call before sleep. The link cannot survive it. */
  suspend(): void {
    if (this.link) {
      this.link.drop();
      this.lost();
    }
    this.closeNetwork();
  }

  resume(): void {
    if (this.running) this.restartNetwork();
  }

  // ─── Commands from the window ───────────────────────────────────────────────

  connect(peerId: string): void {
    const peer = this.peers.find(({ id }) => id === peerId);
    if (peer) this.call(peer.address, peer.port, true);
  }

  connectAddress(input: string): void {
    const match = /^\s*([A-Za-z0-9.-]+)(?::(\d{1,5}))?\s*$/.exec(input);
    const port = match?.[2] ? Number(match[2]) : DEFAULT_LINK_PORT;
    if (!match || port < 1 || port > 65535) {
      this.fail({ code: 'PL-108', message: 'Enter an address such as 192.168.1.20.' });
      return;
    }
    this.call(match[1], port, true);
  }

  disconnect(): void {
    this.link?.sayGoodbye();
    this.dropLinks();
    this.reset();
  }

  answerPairing(allow: boolean): void {
    this.question?.answer(allow);
  }

  forget(peerId: string): void {
    if (this.remotePeer?.id === peerId) this.disconnect();
    this.settings.paired = this.settings.paired.filter(({ id }) => id !== peerId);
    this.saved();
  }

  dismissError(): void {
    this.error = null;
    this.options.onChange();
  }

  /** Output and microphone belong to the Streaming PC, the source to the other. */
  choose(choices: Partial<PcChoices>): void {
    const { outputId, micId, ...gaming } = choices;
    const streaming = { ...(outputId !== undefined && { outputId }), ...(micId !== undefined && { micId }) };
    const [own, theirs] = this.role === 'gaming' ? [gaming, streaming] : [streaming, gaming];
    if (Object.keys(own).length > 0) this.chooseLocal(own);
    if (Object.keys(theirs).length > 0) this.link?.send({ t: 'choose', choices: theirs });
  }

  setLatency(latencyMs: number): void {
    this.changeShared(this.role, latencyMs);
  }

  swapRoles(): void {
    this.changeShared(otherRole(this.role), this.settings.latencyMs);
  }

  saveSettings(changes: LocalSettings): void {
    const network = changes.adapter !== undefined || changes.discoveryPort !== undefined;
    Object.assign(this.settings, changes);
    this.saved();
    if (network) this.restartNetwork();
  }

  refreshApps(): void {
    if (this.role === 'gaming') this.options.onRefreshApps();
    else this.link?.send({ t: 'refresh-apps' });
  }

  sendSignal(signal: MediaSignal): void {
    this.link?.send({ t: 'signal', signal });
  }

  /** New facts about this PC: its devices, apps or notices. */
  report(changes: LocalReport & Partial<Pick<PcInfo, 'apps' | 'sourceDevices' | 'sourceNotice'>>): void {
    this.info = { ...this.info, ...changes };
    this.infoChanged();
  }

  // ─── State ──────────────────────────────────────────────────────────────────

  get role(): Role {
    return this.settings.role;
  }

  get connected(): boolean {
    return this.phase === 'connected';
  }

  get active(): boolean {
    return this.phase === 'connected' || this.phase === 'reconnecting' || runsInBackground(this.settings);
  }

  get source(): PcInfo['source'] {
    return this.info.source;
  }

  view(): PcLinkView {
    const { settings } = this;
    return {
      phase: this.phase,
      error: this.error,
      pairRequest: this.question?.name ?? null,
      selfName: this.options.name,
      selfAddress: this.adapter?.address ?? '',
      selfPort: this.listenPort,
      remoteName: this.remotePeer?.name ?? '',
      remoteAddress: this.remoteAddress,
      initiator: this.initiator,
      role: settings.role,
      latencyMs: settings.latencyMs,
      local: this.info,
      remote: this.remoteInfo,
      peers: this.peers.map((peer) => ({ ...peer, paired: this.keyFor(peer.id) !== undefined })),
      connectAtStart: settings.connectAtStart,
      adapter: settings.adapter,
      adapters: this.options.listAdapters(),
      discoveryPort: settings.discoveryPort,
      paired: settings.paired.map(({ id, name }) => ({ id, name })),
      version: this.options.version,
    };
  }

  private chooseLocal(choices: Partial<PcChoices>): void {
    Object.assign(this.settings, choices);
    this.info = { ...this.info, ...choices };
    this.options.save(this.settings);
    this.infoChanged();
  }

  private infoChanged(): void {
    if (this.connected) this.link?.send({ t: 'info', info: this.info });
    this.options.onChange();
  }

  /** The PC that accepted the link decides, so both always end up the same. */
  private changeShared(ownRole: Role, latencyMs: number): void {
    const acceptorRole = this.initiator ? otherRole(ownRole) : ownRole;
    if (this.connected && this.initiator) {
      this.link?.send({ t: 'set-shared', shared: { acceptorRole, latencyMs } });
      return;
    }
    this.applyShared(ownRole, latencyMs);
    if (this.connected) this.link?.send({ t: 'shared', shared: { acceptorRole, latencyMs } });
  }

  private applyShared(ownRole: Role, latencyMs: number): void {
    this.settings.role = ownRole;
    this.settings.latencyMs = latencyMs;
    this.saved();
  }

  private saved(): void {
    this.options.save(this.settings);
    this.options.onChange();
  }

  private keyFor(peerId: string): string | undefined {
    return this.settings.paired.find(({ id }) => id === peerId)?.key;
  }

  private fail(error: LinkError): void {
    this.error = error;
    this.options.onChange();
  }

  private reset(error: LinkError | null = null): void {
    clearTimeout(this.retryTimer);
    this.link = null;
    this.phase = 'idle';
    this.initiator = false;
    this.remotePeer = null;
    this.remoteAddress = '';
    this.remoteInfo = null;
    this.retry = 0;
    this.error = error;
    this.options.onChange();
  }

  // ─── Network ────────────────────────────────────────────────────────────────

  private currentAdapter(): NetworkAdapter | null {
    return pickAdapter(this.options.listAdapters(), this.settings.adapter);
  }

  private openNetwork(port = DEFAULT_LINK_PORT): void {
    this.adapter = this.currentAdapter();
    if (!this.adapter) {
      this.fail({ code: 'PL-109', message: 'This PC has no network connection on the selected adapter.' });
      return;
    }
    if (this.error?.code === 'PL-109') this.error = null;
    const { adapter } = this;
    const server = new WebSocketServer({ host: adapter.address, port, maxPayload: 16 * 1024 * 1024 });
    this.server = server;
    server.on('listening', () => {
      if (this.server !== server) return;
      this.listenPort = (server.address() as AddressInfo).port;
      const self = { id: this.settings.id, name: this.options.name, port: this.listenPort };
      this.discovery.start(self, adapter, this.settings.discoveryPort);
      this.options.onChange();
    });
    server.on('connection', (socket, request) =>
      this.accept(socket, (request.socket.remoteAddress ?? '').replace(/^::ffff:/, ''))
    );
    server.on('error', (err: NodeJS.ErrnoException) => {
      if (this.server !== server) return;
      this.closeNetwork();
      // Another program has the usual port. Discovery announces the new one.
      if (port !== 0 && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) this.openNetwork(0);
      else this.fail({ code: 'PL-110', message: `PC Link could not start on this network (${err.code ?? err.message}).` });
    });
  }

  private closeNetwork(): void {
    this.discovery.stop();
    const { server } = this;
    this.server = null;
    this.adapter = null;
    server?.close();
  }

  private restartNetwork(): void {
    this.closeNetwork();
    this.openNetwork();
    if (this.link) {
      this.link.drop();
      this.lost();
    }
  }

  // ─── Links ──────────────────────────────────────────────────────────────────

  private call(address: string, port: number, byUser: boolean): void {
    if (byUser) {
      this.dropLinks();
      this.reset();
      this.phase = 'connecting';
      this.options.onChange();
    }
    const socket = new WebSocket(`ws://${address}:${port}`, {
      localAddress: this.adapter?.address,
      handshakeTimeout: 5000,
      maxPayload: 16 * 1024 * 1024,
    });
    const link = this.createLink(socket, address, true, {
      mayPair: byUser,
      onPairing: () => {
        this.phase = 'pairing';
        this.options.onChange();
      },
    });
    this.outgoing = link;
  }

  private accept(socket: WebSocket, address: string): void {
    const link = this.createLink(socket, address, false, {
      refuse: (peer) => {
        if (this.link && this.remotePeer?.id !== peer.id) return 'busy';
        if (this.question) return 'busy';
        // Both PCs called each other at once: keep the call from the lower id.
        if (this.outgoing && this.phase !== 'pairing' && this.settings.id < peer.id) return 'busy';
        return null;
      },
      askUser: (peer) =>
        new Promise((resolve) => {
          // The other PC then tells its user to open PC Link here.
          if (!this.options.canAsk()) {
            this.pending.delete(link);
            link.drop();
            return;
          }
          const answer = (allow: boolean): void => {
            this.question = null;
            this.options.onChange();
            resolve(allow);
          };
          this.question = { name: peer.name, answer };
          this.options.onChange();
        }),
    });
  }

  private createLink(
    socket: WebSocket,
    address: string,
    initiator: boolean,
    extra: Pick<ConstructorParameters<typeof Link>[1], 'mayPair' | 'onPairing' | 'refuse' | 'askUser'>
  ): Link {
    let asked = false;
    const link: Link = new Link(socket, {
      self: { id: this.settings.id, name: this.options.name, port: this.listenPort || DEFAULT_LINK_PORT },
      initiator,
      findKey: (peerId) => this.keyFor(peerId),
      ...extra,
      askUser: extra.askUser && ((peer) => {
        asked = true;
        return extra.askUser!(peer);
      }),
      onReady: (peer, key) => this.established(link, peer, key, address, initiator),
      onMessage: (message) => {
        if (this.link === link) this.receive(message);
      },
      onClosed: (reason) => {
        this.pending.delete(link);
        if (asked && this.question) this.question.answer(false);
        if (this.link === link) {
          if (reason === 'bye') this.reset();
          else this.lost();
        } else if (this.outgoing === link) {
          this.outgoing = null;
          this.callFailed(reason);
        }
      },
    });
    this.pending.add(link);
    return link;
  }

  private established(link: Link, peer: PeerIdentity, key: string, address: string, initiator: boolean): void {
    this.pending.delete(link);
    const replaced = this.link;
    this.link = link;
    replaced?.drop();
    this.dropPending();
    clearTimeout(this.retryTimer);
    this.retry = 0;
    this.phase = 'connected';
    this.error = null;
    this.initiator = initiator;
    this.remotePeer = peer;
    this.remoteAddress = address;
    this.remoteInfo = null;
    this.settings.lastPeerId = peer.id;
    this.settings.paired = [
      ...this.settings.paired.filter(({ id }) => id !== peer.id),
      { id: peer.id, name: peer.name, key, address, port: peer.port },
    ];
    this.saved();
    // Roles go first: the other window starts its audio once it has the info.
    if (!initiator) {
      link.send({ t: 'shared', shared: { acceptorRole: this.role, latencyMs: this.settings.latencyMs } });
    }
    link.send({ t: 'info', info: this.info });
  }

  private receive(message: LinkMessage): void {
    switch (message.t) {
      case 'info':
        this.remoteInfo = message.info;
        this.options.onChange();
        break;
      case 'shared':
        if (this.initiator) this.applyShared(otherRole(message.shared.acceptorRole), message.shared.latencyMs);
        break;
      case 'set-shared':
        if (!this.initiator) this.changeShared(message.shared.acceptorRole, message.shared.latencyMs);
        break;
      case 'choose':
        this.chooseLocal(message.choices);
        break;
      case 'refresh-apps':
        this.options.onRefreshApps();
        break;
      case 'signal':
        this.options.onSignal(message.signal);
        break;
    }
  }

  /** The link broke without a goodbye. The PC that called tries again. */
  private lost(): void {
    this.link = null;
    this.phase = 'reconnecting';
    this.options.onChange();
    clearTimeout(this.retryTimer);
    if (this.initiator) this.scheduleRetry();
    else this.retryTimer = setTimeout(() => this.reset(FAILURES['no-answer']), WAIT_FOR_CALLER_MS);
  }

  private reconnectTo(peer: { id: string; name: string; port: number; address: string }): void {
    this.initiator = true;
    this.remotePeer = { id: peer.id, name: peer.name, port: peer.port };
    this.remoteAddress = peer.address;
    this.phase = 'reconnecting';
    this.options.onChange();
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    clearTimeout(this.retryTimer);
    const delay = RETRY_MS[Math.min(this.retry++, RETRY_MS.length - 1)];
    this.retryTimer = setTimeout(() => {
      const id = this.remotePeer?.id;
      // Prefer the address it announces now; it may have changed.
      const target =
        this.peers.find((peer) => peer.id === id) ?? this.settings.paired.find((peer) => peer.id === id);
      if (!target) this.reset(FAILURES['not-paired']);
      else if (!this.adapter) this.scheduleRetry();
      else this.call(target.address, target.port, false);
    }, delay);
  }

  private callFailed(reason: LinkFailure): void {
    const temporary = reason === 'no-answer' || reason === 'lost' || reason === 'bye' || reason === 'busy';
    if (this.phase === 'reconnecting' && temporary) this.scheduleRetry();
    else this.reset(FAILURES[reason === 'lost' || reason === 'bye' ? 'no-answer' : reason]);
  }

  private dropPending(): void {
    this.outgoing = null;
    for (const link of this.pending) link.drop();
    this.pending.clear();
    if (this.question) this.question.answer(false);
  }

  private dropLinks(): void {
    const { link } = this;
    this.link = null;
    link?.drop();
    this.dropPending();
  }
}
