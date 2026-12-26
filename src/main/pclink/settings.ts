import { randomUUID } from 'node:crypto';
import { loadSettings, saveSettings } from '../settings';
import { DEFAULT_DISCOVERY_PORT, type PcLinkSettings } from '../../pclink-types';
import type { AppSettings } from '../../types';

export function loadPcLinkSettings(): PcLinkSettings {
  return {
    id: randomUUID(),
    role: 'gaming',
    latencyMs: 40,
    autoConnect: false,
    lastPeerId: '',
    adapter: '',
    discoveryPort: DEFAULT_DISCOVERY_PORT,
    paired: [],
    source: { kind: 'all' },
    outputId: 'default',
    micId: 'default',
    micOutputId: '',
    ...loadSettings().pcLink,
  };
}

export function savePcLinkSettings(pcLink: PcLinkSettings): void {
  saveSettings({ pcLink });
}

/** A copy without the PC Link identity and keys, for export and the main window. */
export function withoutPairing(settings: AppSettings): AppSettings {
  const { pcLink: _private, ...rest } = settings;
  return rest;
}
