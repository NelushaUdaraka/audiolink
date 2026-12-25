import os from 'node:os';
import type { NetworkAdapter } from '../../pclink-types.ts';

const VIRTUAL = /vethernet|virtual|vmware|hyper-v|wsl|docker|vpn|tailscale|zerotier|wireguard|tap|tun|bluetooth/i;
const WIRELESS = /wi-?fi|wireless|wlan/i;

/** Lower is a better automatic choice: wired, then Wi-Fi, then virtual. */
function rank({ name, address }: NetworkAdapter): number {
  if (VIRTUAL.test(name)) return 3;
  if (address.startsWith('169.254.')) return 2; // no address from a router
  return WIRELESS.test(name) ? 1 : 0;
}

export function sortAdapters(adapters: NetworkAdapter[]): NetworkAdapter[] {
  return [...adapters].sort((a, b) => rank(a) - rank(b));
}

export function listAdapters(): NetworkAdapter[] {
  return sortAdapters(
    Object.entries(os.networkInterfaces()).flatMap(([name, addresses]) =>
      (addresses ?? [])
        .filter((entry) => entry.family === 'IPv4' && !entry.internal)
        .map(({ address }) => ({ name, address }))
    )
  );
}

/** The adapter the user picked, or the best one when none is picked. */
export function pickAdapter(adapters: NetworkAdapter[], name: string): NetworkAdapter | null {
  if (name === '') return adapters[0] ?? null;
  return adapters.find((adapter) => adapter.name === name) ?? null;
}
