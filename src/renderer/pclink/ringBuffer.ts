/** Most audio to hold, in frames at 48 kHz (60 ms). More would only add delay. */
export const MAX_FRAMES = 2880;
/** Audio to collect before playing, in frames (20 ms). Hides uneven delivery. */
export const START_FRAMES = 960;

/** Joins irregular 16-bit stereo chunks into a steady stream of float samples. */
export class StereoRingBuffer {
  private readonly samples = new Float32Array(MAX_FRAMES * 2);
  private readFrame = 0;
  private frames = 0;
  private playing = false;
  /** Times the stream ran dry after it had started. */
  underruns = 0;

  get bufferedFrames(): number {
    return this.frames;
  }

  write(chunk: Int16Array): void {
    let incoming = chunk.length / 2;
    let offset = 0;
    if (incoming > MAX_FRAMES) {
      offset = (incoming - MAX_FRAMES) * 2;
      incoming = MAX_FRAMES;
    }
    // When full, drop the oldest audio down to the normal starting level.
    if (this.frames + incoming > MAX_FRAMES) {
      const keep = Math.min(this.frames, Math.max(0, START_FRAMES - incoming));
      this.skip(this.frames - keep);
    }
    let position = ((this.readFrame + this.frames) % MAX_FRAMES) * 2;
    for (let i = offset; i < chunk.length; i++) {
      this.samples[position] = chunk[i] / 32768;
      position = (position + 1) % this.samples.length;
    }
    this.frames += incoming;
  }

  /** Fills both channels, with silence for whatever is missing. */
  read(left: Float32Array, right: Float32Array): void {
    if (!this.playing && this.frames >= START_FRAMES) this.playing = true;
    const available = this.playing ? Math.min(this.frames, left.length) : 0;
    for (let i = 0; i < available; i++) {
      const position = ((this.readFrame + i) % MAX_FRAMES) * 2;
      left[i] = this.samples[position];
      right[i] = this.samples[position + 1];
    }
    left.fill(0, available);
    right.fill(0, available);
    this.skip(available);
    if (this.playing && available < left.length) {
      this.playing = false;
      this.underruns++;
    }
  }

  private skip(count: number): void {
    this.readFrame = (this.readFrame + count) % MAX_FRAMES;
    this.frames -= count;
  }
}
