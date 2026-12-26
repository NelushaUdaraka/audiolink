import type { DeviceOption, PcInfo } from '../../pclink-types.ts';

/** Saved when the user does not want to hear or use the received microphone. */
export const MIC_OUTPUT_OFF = 'off';

const plain = (label: string): string => label.replace(/^Default - /, '');

/**
 * The device on the Gaming PC that plays the received microphone. Without a
 * choice that is VB-CABLE, because games can only listen to a virtual cable.
 * A missing device gives null, so the microphone never moves to the speakers.
 */
export function micOutput({ outputs, micOutputId }: Pick<PcInfo, 'outputs' | 'micOutputId'>): DeviceOption | null {
  if (micOutputId === '') return outputs.find(({ label }) => label.startsWith('CABLE Input')) ?? null;
  return outputs.find(({ id }) => id === micOutputId) ?? null;
}

/** True for devices that other apps can listen to, such as VB-CABLE or Voicemeeter. */
export function isVirtual(label: string): boolean {
  return /\bcable\b|virtual|voicemeeter|vb-audio|wave link/i.test(label);
}

/** The microphone to choose in a game: "CABLE Input" is heard on "CABLE Output". */
export function gameMicName(device: DeviceOption | null, mics: DeviceOption[]): string {
  const [, cable] = (device && isVirtual(device.label) && /^(.*?)\bInput\b/.exec(plain(device.label))) || [];
  if (cable === undefined) return '';
  const name = `${cable}Output`;
  return mics.find(({ label }) => label.startsWith(name))?.label ?? name;
}
