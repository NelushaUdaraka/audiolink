import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FrameAligner, LineReader } from '../src/main/pclink/pcm.ts';

test('FrameAligner only releases whole stereo frames and loses no bytes', () => {
  const aligner = new FrameAligner();
  const input = Uint8Array.from({ length: 24 }, (_, i) => i);
  const output: number[] = [];
  for (const [from, to] of [[0, 3], [3, 4], [4, 13], [13, 24]]) {
    const whole = aligner.push(input.subarray(from, to));
    assert.equal(whole.length % 4, 0);
    output.push(...whole);
  }
  assert.deepEqual(output, [...input]);
});

test('LineReader joins lines that arrive in pieces', () => {
  const reader = new LineReader();
  assert.deepEqual(reader.push('{"a":'), []);
  assert.deepEqual(reader.push('1}\r\n{"b":2}\n{"c"'), ['{"a":1}', '{"b":2}']);
  assert.deepEqual(reader.push(':3}\n'), ['{"c":3}']);
});
