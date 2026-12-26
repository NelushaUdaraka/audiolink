import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { fields, linkMessage, portNumber, PROTOCOL, sentMessage, text, type LinkMessage } from './messages.ts';
import { createEphemeral, pairingKey, SecureChannel, sharedSecret } from './secureChannel.ts';

const HANDSHAKE_MS = 8000;
const PAIRING_MS = 120_000;
const PING_MS = 2000;
const MAX_SILENCE_MS = 6000;

export type LinkFailure = 'no-answer' | 'version' | 'declined' | 'busy' | 'not-paired' | 'bad-key' | 'lost' | 'bye';

export interface PeerIdentity {
  id: string;
  name: string;
  /** Port the other PC listens on, for connecting to it later. */
  port: number;
}

export interface LinkOptions {
  self: PeerIdentity;
  initiator: boolean;
  /** Key from an earlier pairing with this PC, if any. */
  findKey: (peerId: string) => string | undefined;
  /** Acceptor: may this PC continue? Returns a reason to refuse. */
  refuse?: (peer: PeerIdentity) => LinkFailure | null;
  /** Acceptor: ask the user about a PC that is not paired yet. */
  askUser?: (peer: PeerIdentity) => Promise<boolean>;
  /** Initiator: ask for pairing when needed. Automatic connections do not. */
  mayPair?: boolean;
  onPairing?: () => void;
  onReady: (peer: PeerIdentity, key: string) => void;
  onMessage: (message: LinkMessage) => void;
  onClosed: (reason: LinkFailure) => void;
}

/**
 * One control connection between two PCs.
 *
 * Handshake: both sides send a plain "hello" with a one-time public key. If
 * both hold a pairing key, everything after that is encrypted. If not, the
 * initiator sends "pair", the other user allows it, and both derive a new key.
 */
export class Link {
  peer: PeerIdentity | null = null;
  private readonly socket: WebSocket;
  private readonly options: LinkOptions;
  private readonly ephemeral = createEphemeral();
  private readonly nonce = randomBytes(16).toString('base64');
  private secret: Buffer = Buffer.alloc(0);
  private transcript = '';
  private key = '';
  private channel: SecureChannel | null = null;
  private ready = false;
  private closed = false;
  private asking = false;
  private lastHeard = Date.now();
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private pings: ReturnType<typeof setInterval> | undefined;

  constructor(socket: WebSocket, options: LinkOptions) {
    this.socket = socket;
    this.options = options;
    this.setDeadline(HANDSHAKE_MS);
    if (socket.readyState === WebSocket.OPEN) this.sendHello();
    else socket.once('open', () => this.sendHello());
    socket.on('message', (data, isBinary) => {
      this.lastHeard = Date.now();
      try {
        this.receive(data as Buffer, isBinary);
      } catch {
        this.end(this.channel && !this.ready ? 'bad-key' : 'lost');
      }
    });
    socket.on('pong', () => { this.lastHeard = Date.now(); });
    socket.on('ping', () => { this.lastHeard = Date.now(); });
    socket.on('error', () => this.end(this.ready ? 'lost' : 'no-answer'));
    socket.on('close', () => this.end(this.ready ? 'lost' : this.channel ? 'bad-key' : 'no-answer'));
  }

  send(message: LinkMessage): void {
    if (this.channel && this.socket.readyState === WebSocket.OPEN) this.socket.send(this.channel.seal(sentMessage(message)));
  }

  /** Ends the link on purpose, so the other PC does not reconnect. */
  sayGoodbye(): void {
    this.send({ t: 'bye' });
    this.end('bye', false);
  }

  /** Drops the link without telling the other PC why. */
  drop(): void {
    this.end('lost', false);
  }

  private sendPlain(message: Record<string, unknown>): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private sendHello(): void {
    this.sendPlain({
      t: 'hello',
      protocol: PROTOCOL,
      ...this.options.self,
      publicKey: this.ephemeral.publicKey,
      nonce: this.nonce,
    });
  }

  private receive(data: Buffer, isBinary: boolean): void {
    if (isBinary) {
      if (!this.channel) throw new Error('encrypted message before the handshake');
      const message = linkMessage(this.channel.open(data));
      if (!message) return; // sent by a newer version; safe to ignore
      if (!this.ready) this.becomeReady();
      if (message.t === 'bye') this.end('bye');
      else if (message.t !== 'ready') this.options.onMessage(message);
      return;
    }
    if (this.channel) throw new Error('plain message after the handshake');
    const message = fields(JSON.parse(data.toString('utf8')));
    if (message?.t === 'hello' && !this.peer) this.receiveHello(message);
    else if (message?.t === 'refused') this.end(refusal(message.reason));
    else if (message?.t === 'paired?' && this.options.initiator) this.receiveKeyState(message.known === true);
    else if (message?.t === 'secure' && !this.options.initiator && this.key !== '') this.openChannel();
    else if (message?.t === 'pair' && !this.options.initiator && this.peer && !this.asking)
      void this.askToPair(this.peer);
    else if (message?.t === 'allowed' && this.options.initiator && this.asking) this.pair();
    else throw new Error('unexpected message');
  }

  private receiveHello(message: Record<string, unknown>): void {
    if (message.protocol !== PROTOCOL) {
      this.refuse('version');
      return;
    }
    const id = text(message.id, 64);
    const name = text(message.name, 64);
    const port = portNumber(message.port);
    const publicKey = text(message.publicKey, 200);
    const nonce = text(message.nonce, 64);
    if (!id || !name || port === null || !publicKey || !nonce) throw new Error('bad hello');
    this.peer = { id, name, port };
    this.secret = sharedSecret(this.ephemeral, publicKey);
    const own = [this.options.self.id, this.nonce, this.ephemeral.publicKey];
    const other = [id, nonce, publicKey];
    this.transcript = JSON.stringify(this.options.initiator ? [own, other] : [other, own]);

    if (this.options.initiator) return; // wait for "paired?" or "refused"
    const reason = this.options.refuse?.(this.peer);
    if (reason) {
      this.refuse(reason);
      return;
    }
    // The initiator answers with "secure" when it has the key too, else "pair".
    const key = this.options.findKey(id);
    this.sendPlain({ t: 'paired?', known: key !== undefined });
    if (key !== undefined) this.key = key;
  }

  /** Initiator: the other PC said whether it still holds a key for us. */
  private receiveKeyState(known: boolean): void {
    if (!this.peer) throw new Error('missing hello');
    const key = this.options.findKey(this.peer.id);
    if (known && key !== undefined) {
      this.key = key;
      this.sendPlain({ t: 'secure' });
      this.openChannel();
    } else if (this.options.mayPair) {
      this.asking = true;
      this.setDeadline(PAIRING_MS);
      this.options.onPairing?.();
      this.sendPlain({ t: 'pair' });
    } else {
      this.end('not-paired');
    }
  }

  private async askToPair(peer: PeerIdentity): Promise<void> {
    this.asking = true;
    this.setDeadline(PAIRING_MS);
    const allowed = (await this.options.askUser?.(peer)) ?? false;
    if (this.closed) return;
    if (!allowed) {
      this.refuse('declined');
      return;
    }
    this.sendPlain({ t: 'allowed' });
    this.pair();
  }

  private pair(): void {
    this.key = pairingKey(this.secret, this.transcript);
    this.openChannel();
  }

  private openChannel(): void {
    this.channel = new SecureChannel(this.secret, this.key, this.transcript, this.options.initiator);
    this.setDeadline(HANDSHAKE_MS);
    this.send({ t: 'ready' });
  }

  /** The first readable message proves that the other PC holds the same key. */
  private becomeReady(): void {
    this.ready = true;
    clearTimeout(this.deadline);
    this.pings = setInterval(() => {
      if (Date.now() - this.lastHeard > MAX_SILENCE_MS) this.end('lost');
      else this.socket.ping();
    }, PING_MS);
    this.options.onReady(this.peer!, this.key);
  }

  private refuse(reason: LinkFailure): void {
    this.sendPlain({ t: 'refused', reason });
    this.end(reason);
  }

  private setDeadline(milliseconds: number): void {
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.end(this.asking ? 'declined' : 'no-answer'), milliseconds);
  }

  private end(reason: LinkFailure, notify = true): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.deadline);
    clearInterval(this.pings);
    this.socket.close();
    // A dead network never completes the closing handshake.
    setTimeout(() => this.socket.terminate(), 1000).unref();
    if (notify) this.options.onClosed(reason);
  }
}

function refusal(reason: unknown): LinkFailure {
  return reason === 'version' || reason === 'declined' || reason === 'busy' ? reason : 'no-answer';
}
