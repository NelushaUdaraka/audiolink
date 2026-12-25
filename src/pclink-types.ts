export interface OpenApp {
  pid: number;
  title: string;
  /** Full path of the program, empty when Windows does not allow reading it. */
  path: string;
}

export type AudioSource =
  | { kind: 'all' }
  | { kind: 'foreground' }
  | { kind: 'app'; pid: number };

export type CaptureStatus =
  | { state: 'capturing'; pid: number; title?: string }
  | { state: 'app-closed'; pid: number; title?: string }
  | { state: 'error'; message: string };

export interface NetworkAdapter {
  name: string;
  address: string;
}

export interface LabInfo {
  version: string;
  windows: string;
}

export interface PcLinkLabAPI {
  getInfo: () => Promise<LabInfo>;
  listApps: () => Promise<OpenApp[]>;
  listAdapters: () => Promise<NetworkAdapter[]>;
  /** Audio is delivered on a MessagePort posted to the window as PCM_PORT_MESSAGE. */
  startCapture: (source: AudioSource) => Promise<void>;
  stopCapture: () => Promise<void>;
  onCaptureStatus: (callback: (status: CaptureStatus) => void) => void;
}

export const PCM_PORT_MESSAGE = 'pclink-pcm-port';
