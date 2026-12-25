/** Bytes in one 16-bit stereo frame. */
const FRAME_BYTES = 4;

/**
 * Pipes split data at arbitrary points. This holds back the tail of an
 * unfinished frame, so a split can never swap the channels or add noise.
 */
export class FrameAligner {
  private rest: Uint8Array = new Uint8Array(0);

  push(chunk: Uint8Array): Uint8Array {
    const joined = new Uint8Array(this.rest.length + chunk.length);
    joined.set(this.rest);
    joined.set(chunk, this.rest.length);
    const whole = joined.length - (joined.length % FRAME_BYTES);
    this.rest = joined.slice(whole);
    return joined.slice(0, whole);
  }
}

/** Splits a text stream into complete lines. */
export class LineReader {
  private rest = '';

  push(text: string): string[] {
    const lines = (this.rest + text).split('\n');
    this.rest = lines.pop() ?? '';
    return lines.map((line) => line.trim()).filter((line) => line !== '');
  }
}
