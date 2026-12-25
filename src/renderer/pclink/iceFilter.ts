/** Address in an ICE candidate line, with or without the "a=" prefix. */
export function candidateAddress(line: string): string | null {
  const match = /^(?:a=)?candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ /.exec(line);
  return match ? match[1] : null;
}

/** Removes every ICE candidate that is not on the given address. */
export function keepOnlyAddress(sdp: string, address: string): string {
  return sdp
    .split('\r\n')
    .filter((line) => !line.startsWith('a=candidate:') || candidateAddress(line) === address)
    .join('\r\n');
}
