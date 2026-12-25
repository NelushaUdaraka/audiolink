import { contextBridge, ipcRenderer } from 'electron';
import type { PcLinkAPI } from '../pclink-types';

// A sandboxed preload must stay a single file, so this repeats the value of
// PCM_PORT_MESSAGE instead of importing it.
const PORT_MESSAGE = 'pclink-pcm-port';

const send = (channel: string) => (...args: unknown[]): void => ipcRenderer.send(`pclink:${channel}`, ...args);

const pcLink: PcLinkAPI = {
  getView: () => ipcRenderer.invoke('pclink:get-view'),
  onView: (callback) => {
    ipcRenderer.on('pclink:view', (_e, view) => callback(view));
  },
  onSignal: (callback) => {
    ipcRenderer.on('pclink:signal', (_e, signal) => callback(signal));
  },
  sendSignal: send('signal'),
  connect: send('connect'),
  connectAddress: send('connect-address'),
  disconnect: send('disconnect'),
  answerPairing: send('answer-pairing'),
  forget: send('forget'),
  dismissError: send('dismiss-error'),
  choose: send('choose'),
  setLatency: send('set-latency'),
  swapRoles: send('swap-roles'),
  saveSettings: send('save-settings'),
  refreshApps: send('refresh-apps'),
  report: send('report'),
  openAudioPort: send('open-audio-port'),
  openVbCablePage: send('open-vb-cable-page'),
  minimize: send('minimize'),
  maximize: send('maximize'),
  close: send('close'),
};

contextBridge.exposeInMainWorld('pcLink', pcLink);

// Ports cannot cross the context bridge, so hand them over with postMessage.
ipcRenderer.on(PORT_MESSAGE, (event) => window.postMessage(PORT_MESSAGE, '*', event.ports));
