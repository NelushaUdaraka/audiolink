/** What a PC receives: the game in stereo, or the microphone in mono. */
export type Incoming = 'game' | 'mic';

const OPTIONS: Record<Incoming, string> = {
  game: 'minptime=10;useinbandfec=1;stereo=1;maxaveragebitrate=256000',
  mic: 'minptime=10;useinbandfec=1;maxaveragebitrate=96000',
};

/**
 * Sets the Opus quality in a local description. Each PC describes what it wants
 * to receive, and the other PC's encoder follows that.
 */
export function describeIncoming(sdp: string, incoming: Incoming): string {
  const payload = /a=rtpmap:(\d+) opus\/48000\/2/i.exec(sdp)?.[1];
  if (!payload) return sdp;
  return sdp
    .replace(/a=ptime:\d+\r\n/g, '')
    .replace(new RegExp(`a=fmtp:${payload} [^\r\n]*`), `a=fmtp:${payload} ${OPTIONS[incoming]}\r\na=ptime:10`);
}
