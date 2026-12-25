import { ipcMain } from 'electron';
import { createSocket, type Socket } from 'node:dgram';
import os from 'node:os';
import { mainWindow } from '../window';

// Two sockets, because Home and Client search for other PCs while this PC may
// be sharing its own audio.
let announceSocket: Socket | null = null;
let announceInterval: ReturnType<typeof setInterval> | null = null;
let announced: { ip: string; port: number } | null = null;
let searchSocket: Socket | null = null;
const DISCOVERY_PORT = 41234;
const MULTICAST_ADDR = '239.255.255.250';

export function getLocalIP(): string {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    const ifaceList = interfaces[name];
    if (!ifaceList) continue;
    for (const iface of ifaceList) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return '127.0.0.1';
}

const announcedName = (): string => `${os.hostname()} - AudioLink`;

export function startUdpBroadcast(signalingPort: number): void {
  stopUdpBroadcast();
  const socket = createSocket({ type: 'udp4', reuseAddr: true });
  announceSocket = socket;
  socket.on('error', (err) => console.error('Could not announce this PC:', err.message));
  socket.bind(() => {
    // If stop was called before bind completed, this socket is already closed
    if (announceSocket !== socket) return;
    announceInterval = setInterval(() => {
      announced = { ip: getLocalIP(), port: signalingPort };
      const msg = JSON.stringify({ name: announcedName(), ...announced });
      try {
        socket.send(msg, DISCOVERY_PORT, MULTICAST_ADDR);
      } catch { /* socket closed between check and send */ }
    }, 2000);
  });
}

export function stopUdpBroadcast(): void {
  if (announceInterval) { clearInterval(announceInterval); announceInterval = null; }
  try { announceSocket?.close(); } catch { /* already closed */ }
  announceSocket = null;
  announced = null;
}

function stopSearch(): void {
  try { searchSocket?.close(); } catch { /* already closed */ }
  searchSocket = null;
}

export function registerDiscoveryIpc(): void {
  ipcMain.handle('start-discovery', () => {
    if (searchSocket) return;
    const socket = createSocket({ type: 'udp4', reuseAddr: true });
    searchSocket = socket;
    socket.on('message', (msg) => {
      try {
        const { name, ip, port } = JSON.parse(msg.toString());
        if (typeof name !== 'string' || typeof ip !== 'string' || typeof port !== 'number') return;
        // This PC hears its own announcements too
        if (ip === announced?.ip && port === announced.port && name === announcedName()) return;
        mainWindow?.webContents.send('server-discovered', { name, ip, port });
      } catch { /* ignore malformed packets */ }
    });
    // Without this handler, a port that is in use would stop the app
    socket.on('error', (err) => {
      console.error('Could not search the network:', err.message);
      if (searchSocket === socket) stopSearch();
    });
    socket.bind(DISCOVERY_PORT, () => {
      if (searchSocket !== socket) return;
      try {
        socket.addMembership(MULTICAST_ADDR);
      } catch (err) {
        console.error('Could not join the discovery group:', err);
      }
    });
  });

  ipcMain.handle('stop-discovery', stopSearch);
}
