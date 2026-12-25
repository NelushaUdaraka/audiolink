import { StereoRingBuffer } from './ringBuffer';

// TypeScript's DOM library does not describe the AudioWorklet global scope.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

/** Plays PCM that arrives on a MessagePort. Send the port as a message. */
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

registerProcessor('pcm-source', PcmSourceProcessor);
