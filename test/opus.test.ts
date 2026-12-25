import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeIncoming } from '../src/renderer/pclink/opus.ts';

const sdp = 'm=audio 9 UDP/TLS/RTP/SAVPF 111 63\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\na=rtpmap:63 red/48000/2\r\na=fmtp:63 111/111\r\n';

test('asks for stereo game audio and a mono microphone', () => {
  const game = describeIncoming(sdp, 'game');
  assert.match(game, /a=fmtp:111 .*stereo=1.*maxaveragebitrate=256000\r\na=ptime:10\r\n/);
  assert.match(game, /a=fmtp:63 111\/111\r\n/);
  assert.doesNotMatch(describeIncoming(sdp, 'mic'), /stereo=1/);
});

test('leaves a description without Opus alone', () => {
  assert.equal(describeIncoming('v=0\r\n', 'game'), 'v=0\r\n');
});
