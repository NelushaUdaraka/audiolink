import { contextBridge, ipcRenderer } from 'electron';
import type { PcLinkLabAPI } from '../pclink-types';

// A sandboxed preload must stay a single file, so this repeats the value of
// PCM_PORT_MESSAGE instead of importing it.
const PORT_MESSAGE = 'pclink-pcm-port';

const pcLinkLab: PcLinkLabAPI = {
  getInfo: () => ipcRenderer.invoke('pclink:info'),
  listApps: () => ipcRenderer.invoke('pclink:list-apps'),
  listAdapters: () => ipcRenderer.invoke('pclink:list-adapters'),
  startCapture: (source) => ipcRenderer.invoke('pclink:start-capture', source),
  stopCapture: () => ipcRenderer.invoke('pclink:stop-capture'),
  onCaptureStatus: (callback) => {
    ipcRenderer.on('pclink:capture-status', (_e, status) => callback(status));
  },
};

contextBridge.exposeInMainWorld('pcLinkLab', pcLinkLab);

// Ports cannot cross the context bridge, so hand them over with postMessage.
ipcRenderer.on(PORT_MESSAGE, (event) => window.postMessage(PORT_MESSAGE, '*', event.ports));
