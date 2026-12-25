import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_FRAMES, START_FRAMES, StereoRingBuffer } from '../src/renderer/pclink/ringBuffer.ts';

/** Stereo chunk whose left channel counts up and right channel is its negative. */
function chunk(first: number, frames: number): Int16Array {
  return Int16Array.from({ length: frames * 2 }, (_, i) => (first + (i >> 1)) * (i % 2 ? -1 : 1));
}

function read(buffer: StereoRingBuffer, frames: number): { left: number[]; right: number[] } {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  buffer.read(left, right);
  return { left: [...left].map((v) => v * 32768), right: [...right].map((v) => v * 32768) };
}

test('waits for the starting level, then plays in order across the wrap', () => {
  const buffer = new StereoRingBuffer();
  buffer.write(chunk(1, START_FRAMES - 1));
  assert.ok(read(buffer, 128).left.every((v) => v === 0));
  let written = START_FRAMES - 1;
  let expected = 1;
  for (let round = 0; round < 60; round++) {
    buffer.write(chunk(written + 1, 128));
    written += 128;
    const { left, right } = read(buffer, 128);
    for (let i = 0; i < 128; i++, expected++) {
      assert.equal(left[i], expected);
      assert.equal(right[i], -expected);
    }
  }
  assert.equal(buffer.underruns, 0);
});

test('drops the oldest audio when it falls behind', () => {
  const buffer = new StereoRingBuffer();
  buffer.write(chunk(1, MAX_FRAMES));
  buffer.write(chunk(MAX_FRAMES + 1, 480));
  assert.equal(buffer.bufferedFrames, START_FRAMES);
  assert.equal(read(buffer, 1).left[0], MAX_FRAMES + 480 - START_FRAMES + 1);
});

test('keeps the newest part of an oversized chunk', () => {
  const buffer = new StereoRingBuffer();
  buffer.write(chunk(1, MAX_FRAMES + 100));
  assert.equal(buffer.bufferedFrames, MAX_FRAMES);
  assert.equal(read(buffer, 1).left[0], 101);
});

test('plays silence after running dry and collects audio again', () => {
  const buffer = new StereoRingBuffer();
  buffer.write(chunk(1, START_FRAMES));
  read(buffer, START_FRAMES - 10);
  assert.ok(read(buffer, 128).left.slice(10).every((v) => v === 0));
  assert.equal(buffer.underruns, 1);
  buffer.write(chunk(1, 128));
  assert.ok(read(buffer, 128).left.every((v) => v === 0));
});
