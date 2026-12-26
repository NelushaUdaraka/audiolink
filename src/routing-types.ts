// Audio routing: what the main process and the routing screen share.

export interface RoutingInput {
  id: string;
  kind: 'app' | 'mic';
  /** The program file of an app, or the device id of a microphone. */
  target: string;
  name: string;
  /** The sound card of a microphone. */
  detail: string;
  /** What Windows calls the microphone, also after it is renamed here. */
  device: string;
  collapsed: boolean;
  /** The app plays as it did before, until it gets a cable again. */
  released: boolean;
}

export interface RoutingOutput {
  /** The device id. */
  id: string;
  name: string;
  /** The sound card. */
  detail: string;
  /** What Windows calls the device, also after it is renamed here. */
  device: string;
  /** Index of its cable colour. */
  color: number;
}

export interface RoutingCable {
  input: string;
  output: string;
  /** 0 to 100. */
  volume: number;
  muted: boolean;
}

export interface RoutingSettings {
  on: boolean;
  inputs: RoutingInput[];
  outputs: RoutingOutput[];
  cables: RoutingCable[];
  /** The user has seen the warning about microphones on speakers. */
  warnedOfFeedback: boolean;
}

export const CABLE_COLORS = ['Violet', 'Orange', 'Teal', 'Pink', 'Blue', 'Yellow'];

export type RoutingAction =
  | { type: 'start' | 'stop' | 'retry' | 'open-volume-mixer' }
  | { type: 'add-input'; kind: 'app' | 'mic'; target: string }
  | { type: 'add-output'; id: string }
  | { type: 'connect' | 'disconnect'; input: string; output: string }
  | { type: 'set-volume'; input: string; output: string; volume: number }
  | { type: 'set-muted'; input: string; output: string; muted: boolean }
  | { type: 'mute-input'; input: string; muted: boolean }
  | { type: 'collapse'; input: string; collapsed: boolean }
  /** Puts the input before another one, or at the end. */
  | { type: 'move-input'; input: string; before: string | null }
  | { type: 'rename'; id: string; name: string }
  | { type: 'remove'; id: string }
  | { type: 'set-color'; output: string; color: number }
  | { type: 'set-output-volume'; output: string; volume: number }
  | { type: 'set-output-muted'; output: string; muted: boolean };

/** An app, microphone or output that can be added. */
export interface RoutingOption {
  target: string;
  name: string;
  detail: string;
  icon: string;
}

export interface RoutingView {
  on: boolean;
  /** Routing stopped working, and this says why. */
  error: string;
  inputs: (RoutingInput & { icon: string; note: string; available: boolean; cannotMove: boolean })[];
  outputs: (RoutingOutput & { volume: number; muted: boolean; note: string; available: boolean })[];
  cables: RoutingCable[];
  apps: RoutingOption[];
  microphones: RoutingOption[];
  devices: RoutingOption[];
}

/** Loudest samples, from 0 to 1. */
export interface RoutingLevels {
  inputs: Record<string, number>;
  /** Input, output and level. */
  cables: [string, string, number][];
  outputs: Record<string, number>;
}
