import {
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
} from 'node:crypto';

const TAG_BYTES = 16;

export interface Ephemeral {
  privateKey: KeyObject;
  /** Base64 public key to send to the other PC. */
  publicKey: string;
}

export function createEphemeral(): Ephemeral {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  return { privateKey, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
}

export function sharedSecret(own: Ephemeral, otherPublicKey: string): Buffer {
  const publicKey = createPublicKey({
    key: Buffer.from(otherPublicKey, 'base64'),
    type: 'spki',
    format: 'der',
  });
  return diffieHellman({ privateKey: own.privateKey, publicKey });
}

function derive(secret: Buffer, transcript: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, transcript, `audiolink pc-link ${purpose}`, 32));
}

/** Long-term key for two PCs, made when the user allows the first connection. */
export function pairingKey(secret: Buffer, transcript: string): string {
  return derive(secret, transcript, 'pairing').toString('base64');
}

/**
 * Encrypts control messages with AES-256-GCM. Each session has fresh keys that
 * need both the key exchange and the pairing key, so only a paired PC can read
 * or send messages. Counters make replayed or reordered messages fail.
 */
export class SecureChannel {
  private readonly sendKey: Buffer;
  private readonly receiveKey: Buffer;
  private sent = 0n;
  private received = 0n;

  constructor(secret: Buffer, pairing: string, transcript: string, initiator: boolean) {
    const session = Buffer.concat([secret, Buffer.from(pairing, 'base64')]);
    const fromInitiator = derive(session, transcript, 'initiator');
    const fromAcceptor = derive(session, transcript, 'acceptor');
    this.sendKey = initiator ? fromInitiator : fromAcceptor;
    this.receiveKey = initiator ? fromAcceptor : fromInitiator;
  }

  seal(message: unknown): Buffer {
    const cipher = createCipheriv('aes-256-gcm', this.sendKey, nonce(this.sent++));
    return Buffer.concat([cipher.update(JSON.stringify(message), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  }

  /** Throws when the message was not sealed by the paired PC. */
  open(data: Buffer): unknown {
    const decipher = createDecipheriv('aes-256-gcm', this.receiveKey, nonce(this.received), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(data.subarray(data.length - TAG_BYTES));
    const text = decipher.update(data.subarray(0, data.length - TAG_BYTES), undefined, 'utf8') + decipher.final('utf8');
    this.received++;
    return JSON.parse(text);
  }
}

function nonce(counter: bigint): Buffer {
  const bytes = Buffer.alloc(12);
  bytes.writeBigUInt64BE(counter, 4);
  return bytes;
}
