import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candidateAddress, keepOnlyAddress } from '../src/renderer/pclink/iceFilter.ts';

const wired = 'candidate:1 1 udp 2122260223 192.168.1.10 50000 typ host generation 0';
const wifi = 'candidate:2 1 udp 2122194687 192.168.1.11 50001 typ host generation 0';

test('reads the address of a candidate', () => {
  assert.equal(candidateAddress(wired), '192.168.1.10');
  assert.equal(candidateAddress(`a=${wifi}`), '192.168.1.11');
  assert.equal(candidateAddress(''), null);
});

test('keeps only candidates on the chosen address', () => {
  const sdp = ['v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111', `a=${wired}`, `a=${wifi}`, 'a=mid:0', ''].join('\r\n');
  const kept = keepOnlyAddress(sdp, '192.168.1.10');
  assert.equal(kept, ['v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111', `a=${wired}`, 'a=mid:0', ''].join('\r\n'));
});
