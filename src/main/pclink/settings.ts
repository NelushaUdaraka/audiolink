import { randomUUID } from 'node:crypto';
import { loadSettings, saveSettings } from '../settings';
import { DEFAULT_DISCOVERY_PORT, type PcLinkSettings } from '../../pclink-types';
import type { AppSettings } from '../../types';

export function loadPcLinkSettings(): PcLinkSettings {
  return {
    id: randomUUID(),
    role: 'gaming',
    latencyMs: 40,
    // Up to 0.20.1 this was "autoConnect", off unless the user found it.
    connectAtStart: true,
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

/**
 * A copy for export and the main window, without what belongs to this PC only:
 * the PC Link identity and keys, and the devices of audio routing.
 */
export function portableSettings(settings: AppSettings): AppSettings {
  const { pcLink: _private, routing: _devices, ...rest } = settings;
  return rest;
}
