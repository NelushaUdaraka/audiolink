import { StereoRingBuffer } from './ringBuffer';

// TypeScript's DOM library does not describe the AudioWorklet global scope.
declare const currentTime: number;
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

/** Plays PCM that arrives on a MessagePort. Send the port as the first message. */
class PcmSourceProcessor extends AudioWorkletProcessor {
  private readonly buffer = new StereoRingBuffer();

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<MessagePort>) => {
      data.onmessage = ({ data: chunk }: MessageEvent<Uint8Array>) => {
        this.buffer.write(new Int16Array(chunk.buffer, chunk.byteOffset, chunk.byteLength / 2));
      };
    };
  }

  process(_inputs: Float32Array[][], [output]: Float32Array[][]): boolean {
    this.buffer.read(output[0], output[1]);
    return true;
  }
}

/** Reports the exact time of the first sample above the threshold. */
class OnsetProbeProcessor extends AudioWorkletProcessor {
  private armed = false;

  constructor() {
    super();
    this.port.onmessage = () => {
      this.armed = true;
    };
  }

  process([input]: Float32Array[][]): boolean {
    const samples = input[0];
    if (!this.armed || !samples) return true;
    const index = samples.findIndex((sample) => Math.abs(sample) > 0.05);
    if (index >= 0) {
      this.armed = false;
      this.port.postMessage(currentTime + index / sampleRate);
    }
    return true;
  }
}

registerProcessor('pcm-source', PcmSourceProcessor);
registerProcessor('onset-probe', OnsetProbeProcessor);
