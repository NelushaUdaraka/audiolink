import { api, $, showView, showToast, setHero, syncSliderFill, createDeviceRow } from './utils';
import type { DiscoveredServer } from '../types';

let clientWebSocket: WebSocket | null = null;
let clientPeerConnection: RTCPeerConnection | null = null;
let clientAudioContext: AudioContext | null = null;
let clientAnalyser: AnalyserNode | null = null;
let clientAnimFrame: number | null = null;
let clientGainNode: GainNode | null = null;
let isMuted = false;
let statsInterval: ReturnType<typeof setInterval> | null = null;
const LATENCY_HISTORY_MAX = 60;
const latencyHistory: number[] = [];
let connectionStartTime: number | null = null;
let lastBytesReceived = 0;
let clientStateCallback: (() => void) | null = null;

// ─── State ────────────────────────────────────────────────────────────────────
type Phase = 'idle' | 'connecting' | 'receiving' | 'interrupted' | 'error';

interface Target {
  ip: string;
  port: string;
  name?: string;  // known only for servers found on the network
}

let phase: Phase = 'idle';
let target: Target | null = null;
let failure = { title: '', detail: '' };
let scanning = false;

const addressOf = (t: Target): string => `${t.ip}:${t.port}`;
const nameOf = (t: Target): string => t.name ?? addressOf(t);
const hasSession = (): boolean => phase === 'receiving' || phase === 'interrupted';

function setPhase(next: Phase): void {
  phase = next;
  showClientState();
  renderServers();
  clientStateCallback?.();
}

function showClientState(): void {
  const where = target ? (target.name ? `${target.name} · ${addressOf(target)}` : addressOf(target)) : '';
  if (phase === 'connecting') setHero('client', 'wait', 'Connecting', `To ${where}`);
  else if (phase === 'interrupted') setHero('client', 'wait', 'Connection interrupted', `Waiting for ${where}`);
  else if (phase === 'error') setHero('client', 'error', failure.title, failure.detail);
  else if (phase === 'receiving') setHero('client', isMuted ? 'wait' : 'live', isMuted ? 'Muted' : 'Receiving audio', `From ${where}`);
  else if (servers.size > 0) setHero('client', '', 'Not connected', 'Choose a server to listen to');
  else if (scanning) setHero('client', '', 'Not connected', 'Looking for servers on your network');
  else setHero('client', '', 'Not connected', 'No servers found on your network');

  $('client-find').hidden = hasSession();
  $('client-session').hidden = !hasSession();
  $('btn-retry').hidden = phase !== 'error';
  $('btn-disconnect').hidden = phase !== 'connecting' && !hasSession();
  $('btn-disconnect').textContent = phase === 'connecting' ? 'Cancel' : 'Disconnect';
  $<HTMLButtonElement>('btn-connect').disabled = phase === 'connecting';
}

// ─── Discovery ────────────────────────────────────────────────────────────────
// Every server announces itself every 2 seconds
const servers = new Map<string, DiscoveredServer & { seen: number }>();
const SERVER_GONE_MS = 7000;
const DISCOVERY_TIMEOUT_MS = 10000;
let discoveryTimeout: ReturnType<typeof setTimeout> | null = null;
let goneInterval: ReturnType<typeof setInterval> | null = null;

function connectTo(server: DiscoveredServer): void {
  $<HTMLInputElement>('server-ip-input').value = server.ip;
  $<HTMLInputElement>('server-port-input').value = String(server.port);
  connectClient({ ip: server.ip, port: String(server.port), name: server.name });
}

function renderServers(): void {
  const isTarget = (address: string): boolean => target !== null && addressOf(target) === address;

  $('discovered-servers-list').replaceChildren(...[...servers].map(([address, server]) =>
    createDeviceRow('server', server.name, address, [{
      label: phase === 'connecting' && isTarget(address) ? 'Connecting' : 'Connect',
      style: 'btn--sm btn--accent',
      disabled: phase === 'connecting',
      run: () => connectTo(server),
    }])
  ));
  $('scanning').hidden = !scanning;
  $('btn-rescan').hidden = scanning;
  $('discovery-empty').hidden = servers.size > 0;
  $('discovery-empty-title').textContent = scanning ? 'Searching your network' : 'No servers found';
  $('discovery-empty-text').textContent = scanning
    ? 'Servers appear here as soon as they start streaming.'
    : 'Start Server or Broadcast on the other PC. If it is already running, a firewall may be blocking the search, so enter its address below.';

  // Home: one click connects and opens Client, which shows the PIN prompt and any problem
  $('home-servers-list').replaceChildren(...[...servers].map(([address, server]) => {
    const inUse = getIsClientBusy() && isTarget(address);
    return createDeviceRow('server', server.name, address, [{
      label: inUse ? 'Open' : 'Listen',
      style: 'btn--sm btn--accent',
      run: () => {
        if (!inUse) connectTo(server);
        openClient();
      },
    }]);
  }));
  $('home-servers-empty').hidden = servers.size > 0;
}

function removeGoneServers(): void {
  const before = servers.size;
  for (const [address, server] of servers) {
    if (Date.now() - server.seen > SERVER_GONE_MS) servers.delete(address);
  }
  if (servers.size === before) return;
  showClientState();
  renderServers();
}

/** Home searches for as long as it is open. Client stops after a while and offers to scan again. */
export function startDiscoverySession(limited: boolean): void {
  if (discoveryTimeout) { clearTimeout(discoveryTimeout); discoveryTimeout = null; }
  if (limited) discoveryTimeout = setTimeout(stopDiscoverySession, DISCOVERY_TIMEOUT_MS);
  if (scanning) return;
  scanning = true;
  // Servers from the last search get the time to announce themselves again
  for (const server of servers.values()) server.seen = Date.now();
  goneInterval = setInterval(removeGoneServers, 1000);
  api.startDiscovery();
  showClientState();
  renderServers();
}

/** Stops only the search. The connection stays alive. */
export function stopDiscoverySession(): void {
  if (discoveryTimeout) { clearTimeout(discoveryTimeout); discoveryTimeout = null; }
  if (goneInterval) { clearInterval(goneInterval); goneInterval = null; }
  if (!scanning) return;
  scanning = false;
  api.stopDiscovery();
  showClientState();
  renderServers();
}

api.onServerDiscovered((found) => {
  const address = `${found.ip}:${found.port}`;
  const known = servers.get(address);
  const name = found.name.replace(/ - AudioLink$/, '');
  servers.set(address, { ...found, name, seen: Date.now() });
  if (known?.name === name) return;
  showClientState();
  renderServers();
});

/** Opens the Client screen: the running connection, or the search. */
export async function openClient(): Promise<void> {
  showView('view-client');
  startDiscoverySession(true);
  if (getIsClientBusy()) return;
  const settings = await api.getSettings();
  if (!settings.lastIp || getIsClientBusy()) return;
  $<HTMLInputElement>('server-ip-input').value = settings.lastIp;
  $<HTMLInputElement>('server-port-input').value = String(settings.lastPort || 8765);
}

// ─── Level meter ─────────────────────────────────────────────────────────────
function setupLevelMeter(stream: MediaStream): void {
  if (clientAudioContext) clientAudioContext.close();
  if (clientAnimFrame !== null) cancelAnimationFrame(clientAnimFrame);

  // 'interactive' latency hint tells the browser to use the smallest
  // output buffer it can, minimising playback buffering on the receiver.
  clientAudioContext = new AudioContext({ latencyHint: 'interactive' });

  const selectedSink = $<HTMLSelectElement>('output-device-select').value;
  if (selectedSink && (clientAudioContext as any).setSinkId) {
    (clientAudioContext as any).setSinkId(selectedSink).catch(() => { /* ignore on context creation */ });
  }

  const source = clientAudioContext.createMediaStreamSource(stream);

  clientAnalyser = clientAudioContext.createAnalyser();
  clientAnalyser.fftSize = 256;
  clientAnalyser.smoothingTimeConstant = 0.5;

  const volumeSlider = $<HTMLInputElement>('volume-slider');
  clientGainNode = clientAudioContext.createGain();
  clientGainNode.gain.value = parseInt(volumeSlider.value, 10) / 100;

  source.connect(clientGainNode);
  clientGainNode.connect(clientAudioContext.destination);
  source.connect(clientAnalyser);

  const dataArray = new Uint8Array(clientAnalyser.frequencyBinCount);
  const bar = $<HTMLDivElement>('client-level-bar');

  const tick = (): void => {
    if (!clientAnalyser) return;
    clientAnalyser.getByteFrequencyData(dataArray);
    const avg = dataArray.reduce((a, b) => a + b, 0) / dataArray.length;
    bar.style.width = `${Math.min(100, (avg / 128) * 100)}%`;
    clientAnimFrame = requestAnimationFrame(tick);
  };
  tick();
}

// ─── Output device selector ───────────────────────────────────────────────────
async function refreshOutputDevices(): Promise<void> {
  const select = $<HTMLSelectElement>('output-device-select');
  const previousValue = select.value;
  select.innerHTML = '';

  const defaultOpt = document.createElement('option');
  defaultOpt.value = '';
  defaultOpt.textContent = 'Default';
  select.appendChild(defaultOpt);

  try {
    try {
      const temp = await navigator.mediaDevices.getUserMedia({ audio: true });
      temp.getTracks().forEach((t) => t.stop());
    } catch { /* no mic permission — labels may be generic */ }

    const devices = await navigator.mediaDevices.enumerateDevices();
    devices
      .filter((d) => d.kind === 'audiooutput')
      .forEach((device, i) => {
        const opt = document.createElement('option');
        opt.value = device.deviceId;
        opt.textContent = device.label || `Speaker ${i + 1}`;
        select.appendChild(opt);
      });

    if ([...select.options].some((o) => o.value === previousValue))
      select.value = previousValue;
  } catch (err) {
    console.error('Error enumerating output devices:', err);
  }
}

// ─── Peer connection ──────────────────────────────────────────────────────────
async function setupPeerConnection(offerSdp: string): Promise<void> {
  clientPeerConnection?.close();

  clientPeerConnection = new RTCPeerConnection({
    iceServers: [],  // LAN only
  });

  clientPeerConnection.ontrack = (event) => {
    const audioEl = $<HTMLAudioElement>('audio-output');
    audioEl.srcObject = event.streams[0];
    audioEl.volume = 0;
    setupLevelMeter(event.streams[0]);
    connectionStartTime = Date.now();
    lastBytesReceived = 0;
    setPhase('receiving');

    // Hint the browser to keep the jitter buffer as tight as possible.
    // playoutDelayHint=0 tells Chrome to target minimal playout delay.
    if (event.receiver.track.kind === 'audio') {
      (event.receiver as any).playoutDelayHint = 0;
    }
  };

  clientPeerConnection.onicecandidate = (event) => {
    if (event.candidate && clientWebSocket?.readyState === WebSocket.OPEN) {
      clientWebSocket.send(JSON.stringify({ type: 'ice-candidate', candidate: event.candidate.toJSON() }));
    }
  };

  clientPeerConnection.onconnectionstatechange = () => {
    const state = clientPeerConnection?.connectionState;
    if (state === 'failed') failClient('Disconnected', `The connection to ${nameOf(target!)} was lost`);
    else if (state === 'disconnected' && phase === 'receiving') setPhase('interrupted');
    else if (state === 'connected' && phase === 'interrupted') setPhase('receiving');
  };

  await clientPeerConnection.setRemoteDescription(
    new RTCSessionDescription({ type: 'offer', sdp: offerSdp })
  );
  const answer = await clientPeerConnection.createAnswer();
  let answerSdp = answer.sdp || '';

  // Mirror the offer's transport budget and codec params in the answer so the
  // receiver side doesn't cap the negotiated bitrate below what the server selected.
  answerSdp = answerSdp.replace(/(m=audio[^\r\n]*\r\n)/, '$1b=AS:510\r\n');
  const answerOpusPt = (answerSdp.match(/a=rtpmap:(\d+) opus\/48000\/2/i) ?? [])[1] ?? '111';
  answerSdp = answerSdp.replace(
    new RegExp(`a=fmtp:${answerOpusPt} [^\r\n]*`),
    `a=fmtp:${answerOpusPt} stereo=1;maxaveragebitrate=510000`
  );
  answerSdp = answerSdp.replace(new RegExp(`a=rtcp-fb:${answerOpusPt} transport-cc\r\n`, 'g'), '');

  await clientPeerConnection.setLocalDescription({ type: 'answer', sdp: answerSdp });

  if (clientWebSocket?.readyState === WebSocket.OPEN) {
    clientWebSocket.send(JSON.stringify({ type: 'answer', sdp: answerSdp }));
  }

  // Latency polling
  if (statsInterval) clearInterval(statsInterval);
  statsInterval = setInterval(async () => {
    if (!clientPeerConnection || clientPeerConnection.connectionState !== 'connected') return;
    try {
      const stats = await clientPeerConnection.getStats();
      let rtt = 0, jitter = 0;
      stats.forEach((report) => {
        if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.currentRoundTripTime !== undefined)
          rtt = report.currentRoundTripTime * 1000;

        if (report.type === 'inbound-rtp' && report.kind === 'audio') {
          if (report.jitterBufferDelay !== undefined && report.jitterBufferEmittedCount)
            jitter = (report.jitterBufferDelay / report.jitterBufferEmittedCount) * 1000;

          // Packet loss
          const totalPackets = (report.packetsReceived ?? 0) + (report.packetsLost ?? 0);
          const lossPercent = totalPackets > 0 ? (report.packetsLost / totalPackets) * 100 : 0;
          $<HTMLSpanElement>('packet-loss-text').textContent = `${lossPercent.toFixed(1)}%`;

          // Bandwidth kbps — bytes delta over 1 s interval
          const bytesDelta = (report.bytesReceived ?? 0) - lastBytesReceived;
          lastBytesReceived = report.bytesReceived ?? 0;
          const kbps = Math.round((bytesDelta * 8) / 1000);
          $<HTMLSpanElement>('bandwidth-text').textContent = `${kbps} kbps`;
        }
      });

      // Latency + history
      const totalLatency = Math.round(rtt + jitter);
      if (totalLatency > 0) {
        const text = $('latency-text');
        text.textContent = `${totalLatency} ms`;
        text.dataset.level = totalLatency >= 150 ? 'poor' : totalLatency >= 80 ? 'fair' : 'good';

        latencyHistory.push(totalLatency);
        if (latencyHistory.length > LATENCY_HISTORY_MAX) latencyHistory.shift();
        renderLatencyChart();
      }

      // Uptime
      if (connectionStartTime !== null) {
        const elapsed = Math.floor((Date.now() - connectionStartTime) / 1000);
        const h = Math.floor(elapsed / 3600);
        const m = Math.floor((elapsed % 3600) / 60);
        const s = elapsed % 60;
        const uptimeStr = h > 0
          ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
          : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        $<HTMLSpanElement>('uptime-text').textContent = uptimeStr;
      }
    } catch { /* ignore stats errors */ }
  }, 1000);
}

// ─── Public API ───────────────────────────────────────────────────────────────
/** True from the first audio until the connection ends. */
export function getIsClientConnected(): boolean { return hasSession(); }
function getIsClientBusy(): boolean { return phase === 'connecting' || hasSession(); }

/** What Home says about the connection, or null without one. */
export function getClientSummary(): { title: string; name: string } | null {
  if (!target || !getIsClientBusy()) return null;
  const title = phase === 'connecting' ? 'Connecting'
    : phase === 'interrupted' ? 'Connection interrupted'
    : isMuted ? 'Muted' : 'Receiving audio';
  return { title, name: nameOf(target) };
}
export function setClientStateCallback(cb: () => void): void { clientStateCallback = cb; }

/** What to tell the user when the server ends the connection. The reasons are set in signaling.ts. */
function describeClose(reason: string, wasReceiving: boolean): { title: string; detail: string } {
  const name = nameOf(target!);
  if (reason === 'You are banned from this server') return { title: 'Could not connect', detail: `This PC is banned from ${name}` };
  if (reason === 'Server is at capacity') return { title: 'Could not connect', detail: `${name} has no free places` };
  if (wasReceiving) return { title: 'Disconnected', detail: `${name} ended the connection` };
  return { title: 'Could not connect', detail: `${name} ended the connection` };
}

export function connectClient(to: Target): void {
  cleanupClient();
  target = to;
  setPhase('connecting');

  let socket: WebSocket;
  try {
    socket = new WebSocket(`ws://${to.ip}:${to.port}`);
  } catch {
    failClient('Could not connect', `${addressOf(to)} is not a valid address`);
    return;
  }
  clientWebSocket = socket;

  // Events of a connection that was cancelled or replaced must not change the screen
  const isCurrent = (): boolean => clientWebSocket === socket;

  socket.onopen = () => {
    if (isCurrent()) api.saveSettings({ lastIp: to.ip, lastPort: parseInt(to.port, 10) });
  };

  socket.onmessage = async (event) => {
    if (!isCurrent()) return;
    try {
      const message = JSON.parse(event.data as string);
      if (message.type === 'auth-challenge') {
        $('pin-modal-title').textContent = `Enter the PIN for ${nameOf(to)}`;
        $<HTMLInputElement>('pin-input').value = '';
        $('pin-modal-overlay').hidden = false;
        $<HTMLInputElement>('pin-input').focus();
      } else if (message.type === 'auth-error') {
        failClient('Incorrect PIN', `${nameOf(to)} refused the connection`);
      } else if (message.type === 'offer') {
        await setupPeerConnection(message.sdp);
      } else if (message.type === 'ice-candidate' && clientPeerConnection) {
        await clientPeerConnection.addIceCandidate(new RTCIceCandidate(message.candidate));
      }
    } catch (err) {
      console.error('Error parsing message:', err);
    }
  };

  socket.onclose = (event) => {
    if (!isCurrent()) return;
    const { title, detail } = describeClose(event.reason, hasSession());
    failClient(title, detail);
  };

  // Only a connection that was never opened gives an error here
  socket.onerror = () => {
    if (isCurrent()) failClient('Could not connect', `No answer from ${addressOf(to)}`);
  };
}

export function disconnectClient(): void {
  cleanupClient();
  setPhase('idle');
}

function failClient(title: string, detail: string): void {
  failure = { title, detail };
  cleanupClient();
  setPhase('error');
}

function cleanupClient(): void {
  if (statsInterval) { clearInterval(statsInterval); statsInterval = null; }
  clientPeerConnection?.close();
  clientPeerConnection = null;
  const socket = clientWebSocket;
  clientWebSocket = null;
  socket?.close();

  if (clientAudioContext) { clientAudioContext.close(); clientAudioContext = null; }
  if (clientAnimFrame !== null) cancelAnimationFrame(clientAnimFrame);

  $<HTMLAudioElement>('audio-output').srcObject = null;

  $<HTMLDivElement>('client-level-bar').style.width = '0%';
  connectionStartTime = null;
  lastBytesReceived = 0;
  latencyHistory.length = 0;
  $('latency-text').textContent = '—';
  delete $('latency-text').dataset.level;
  $('latency-summary').textContent = '';
  $('bandwidth-text').textContent = '0 kbps';
  $('uptime-text').textContent = '00:00';
  $('packet-loss-text').textContent = '0.0%';
  $('pin-modal-overlay').hidden = true;
}

// ─── Latency chart ────────────────────────────────────────────────────────────
function renderLatencyChart(): void {
  const canvas = $<HTMLCanvasElement>('latency-canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.offsetWidth === 0) return;

  const dpr = window.devicePixelRatio || 1;
  const W = canvas.offsetWidth;
  const H = canvas.offsetHeight;
  canvas.width  = W * dpr;
  canvas.height = H * dpr;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);

  const PAD = { top: 6, right: 5, bottom: 24, left: 30 };
  const chartW = W - PAD.left - PAD.right;
  const chartH = H - PAD.top  - PAD.bottom;

  // Scale: round max up to nearest nice value
  const rawMax = Math.max(0, ...latencyHistory);
  const niceMax = Math.ceil(Math.max(rawMax, 60) / 60) * 60;
  const range = niceMax;

  // Colors come from the theme tokens so the chart always matches the UI
  const css      = getComputedStyle(document.body);
  const token    = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const accent   = token('--chart-line', '#818cf8');
  const gridCol  = token('--chart-grid', 'rgba(255,255,255,0.07)');
  const labelCol = token('--chart-label', '#8690a6');

  // Grid lines + Y labels (0, a third, two thirds and the top)
  ctx.font = '400 11px Inter, "Segoe UI", system-ui, sans-serif';
  ctx.textAlign    = 'right';
  ctx.textBaseline = 'middle';
  const gridCount = 3;
  for (let i = 0; i <= gridCount; i++) {
    const val = (niceMax * i) / gridCount;
    const y   = PAD.top + chartH - (chartH * i) / gridCount;
    ctx.strokeStyle = gridCol;
    ctx.lineWidth   = 1;
    ctx.beginPath();
    ctx.moveTo(PAD.left, y);
    ctx.lineTo(W, y);
    ctx.stroke();
    ctx.fillStyle = labelCol;
    ctx.fillText(String(Math.round(val)), PAD.left - 8, y);
  }

  // Newest sample is pinned to the right edge ("now"); history scrolls left
  const xOf = (i: number) =>
    PAD.left + ((i + LATENCY_HISTORY_MAX - latencyHistory.length) / (LATENCY_HISTORY_MAX - 1)) * chartW;
  const yOf = (v: number) => PAD.top  + chartH - (v / range) * chartH;

  // X-axis labels
  ctx.textBaseline = 'top';
  for (const age of [60, 40, 20, 0]) {
    ctx.textAlign = age === 60 ? 'left' : age === 0 ? 'right' : 'center';
    const label = age === 0 ? 'now' : age === 60 ? '60 s ago' : `${age} s`;
    ctx.fillText(label, PAD.left + (1 - age / 60) * chartW, PAD.top + chartH + 9);
  }

  if (latencyHistory.length === 0) return;

  // Clip drawing to chart area
  ctx.save();
  ctx.beginPath();
  ctx.rect(PAD.left, PAD.top, chartW, chartH);
  ctx.clip();

  // Gradient fill under curve
  const grad = ctx.createLinearGradient(0, PAD.top, 0, PAD.top + chartH);
  grad.addColorStop(0, token('--chart-fill-top', 'rgba(129,140,248,0.32)'));
  grad.addColorStop(1, token('--chart-fill-bottom', 'rgba(129,140,248,0)'));

  ctx.beginPath();
  ctx.moveTo(xOf(0), yOf(latencyHistory[0]));
  for (let i = 1; i < latencyHistory.length; i++) {
    const cpx = (xOf(i - 1) + xOf(i)) / 2;
    ctx.bezierCurveTo(cpx, yOf(latencyHistory[i - 1]), cpx, yOf(latencyHistory[i]), xOf(i), yOf(latencyHistory[i]));
  }
  ctx.lineTo(xOf(latencyHistory.length - 1), PAD.top + chartH);
  ctx.lineTo(xOf(0), PAD.top + chartH);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // Stroke line
  ctx.beginPath();
  ctx.moveTo(xOf(0), yOf(latencyHistory[0]));
  for (let i = 1; i < latencyHistory.length; i++) {
    const cpx = (xOf(i - 1) + xOf(i)) / 2;
    ctx.bezierCurveTo(cpx, yOf(latencyHistory[i - 1]), cpx, yOf(latencyHistory[i]), xOf(i), yOf(latencyHistory[i]));
  }
  ctx.strokeStyle = accent;
  ctx.lineWidth   = 2;
  ctx.lineJoin    = 'round';
  ctx.lineCap     = 'round';
  ctx.stroke();

  ctx.restore();

  // Dot at latest point (drawn outside clip region so it isn't cut)
  const lx = xOf(latencyHistory.length - 1);
  const ly = Math.max(PAD.top + 4, Math.min(PAD.top + chartH - 4, yOf(latencyHistory[latencyHistory.length - 1])));
  ctx.beginPath();
  ctx.arc(lx, ly, 4, 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.lineWidth   = 2;
  ctx.strokeStyle = token('--surface', '#1b1b30');
  ctx.stroke();

  const avg = Math.round(latencyHistory.reduce((a, b) => a + b, 0) / latencyHistory.length);
  $('latency-summary').textContent = `avg ${avg} ms, max ${rawMax} ms`;
}

// Redraws when the window changes size and when the session appears
new ResizeObserver(renderLatencyChart).observe($('latency-canvas'));
// The colors come from the theme
new MutationObserver(renderLatencyChart).observe(document.body, { attributeFilter: ['class'] });

function showVolume(): void {
  $('volume-value').textContent = isMuted ? 'Muted' : `${$<HTMLInputElement>('volume-slider').value}%`;
}

// ─── Mute ─────────────────────────────────────────────────────────────────────
function applyMuteState(muted: boolean): void {
  isMuted = muted;
  if (clientGainNode) {
    clientGainNode.gain.value = muted ? 0 : parseInt($<HTMLInputElement>('volume-slider').value, 10) / 100;
  }
  $('btn-mute').setAttribute('aria-pressed', String(muted));
  showVolume();
  showClientState();
  clientStateCallback?.();
}

export function toggleMute(): void {
  applyMuteState(!isMuted);
}

export function adjustVolume(delta: number): void {
  const slider = $<HTMLInputElement>('volume-slider');
  const next = Math.max(0, Math.min(300, parseInt(slider.value, 10) + delta));
  slider.value = String(next);
  syncSliderFill(slider);
  if (isMuted) applyMuteState(false);
  else showVolume();
  if (clientGainNode) clientGainNode.gain.value = next / 100;
  api.saveSettings({ volume: next });
}

// ─── Event listeners (registered once at module load) ─────────────────────────
const volumeSlider = $<HTMLInputElement>('volume-slider');

volumeSlider.addEventListener('input', () => {
  const val = parseInt(volumeSlider.value, 10);
  if (isMuted) applyMuteState(false);  // dragging slider auto-unmutes
  else showVolume();
  if (clientGainNode) clientGainNode.gain.value = val / 100;
});

volumeSlider.addEventListener('change', () => {
  api.saveSettings({ volume: parseInt(volumeSlider.value, 10) });
});

$('btn-mute').addEventListener('click', toggleMute);

$('manual-connect').addEventListener('submit', (e) => {
  e.preventDefault();
  const ip = $<HTMLInputElement>('server-ip-input').value.trim();
  if (!ip) {
    showToast('Enter the server address first', 'error');
    $('server-ip-input').focus();
    return;
  }
  const port = $<HTMLInputElement>('server-port-input').value.trim() || '8765';
  connectClient({ ip, port, name: servers.get(`${ip}:${port}`)?.name });
});
$('btn-retry').addEventListener('click', () => { if (target) connectClient(target); });
$('btn-rescan').addEventListener('click', () => startDiscoverySession(true));
$('btn-disconnect').addEventListener('click', disconnectClient);

$('output-device-select').addEventListener('change', () => {
  const deviceId = $<HTMLSelectElement>('output-device-select').value;
  if (clientAudioContext && (clientAudioContext as any).setSinkId) {
    (clientAudioContext as any).setSinkId(deviceId).catch(() =>
      showToast('Could not switch output device', 'error')
    );
  }
  api.saveSettings({ outputDeviceId: deviceId });
});

$('btn-refresh-output-devices').addEventListener('click', refreshOutputDevices);

$('pin-modal').addEventListener('submit', (e) => {
  e.preventDefault();
  const pin = $<HTMLInputElement>('pin-input').value.trim();
  if (!pin) return;
  $('pin-modal-overlay').hidden = true;
  if (clientWebSocket?.readyState === WebSocket.OPEN) {
    clientWebSocket.send(JSON.stringify({ type: 'auth-response', pin }));
  }
});

// Escape route out of the PIN prompt: abandon this connection attempt
$('btn-cancel-pin').addEventListener('click', disconnectClient);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('pin-modal-overlay').hidden) disconnectClient();
});

// ─── Init: restore persisted settings ────────────────────────────────────────
(async () => {
  const settings = await api.getSettings();

  if (settings.volume !== undefined) {
    volumeSlider.value = String(settings.volume);
    showVolume();
    syncSliderFill(volumeSlider);
  }

  // Pre-set saved device ID so refreshOutputDevices can restore it if still present
  if (settings.outputDeviceId) {
    $<HTMLSelectElement>('output-device-select').value = settings.outputDeviceId;
  }

  await refreshOutputDevices();
})();
