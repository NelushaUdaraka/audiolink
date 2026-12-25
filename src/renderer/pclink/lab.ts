import './lab.css';
import workletUrl from './worklets.ts?worker&url';
import { LoopbackLink } from './loopbackLink';
import { PCM_PORT_MESSAGE, type AudioSource, type PcLinkLabAPI } from '../../pclink-types';

const api = (window as unknown as { pcLinkLab: PcLinkLabAPI }).pcLinkLab;
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

/** Everything worth reporting back, filled in as the tests run. */
const results: Record<string, unknown> = {};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function fillSelect(select: HTMLSelectElement, options: { value: string; label: string }[]): void {
  const previous = select.value;
  select.replaceChildren(...options.map(({ value, label }) => new Option(label, value)));
  if (options.some(({ value }) => value === previous)) select.value = previous;
}

// ─── Level meters ─────────────────────────────────────────────────────────────

/** Shows the peak level of a node and remembers the highest one under `name`. */
function showLevel(node: AudioNode, meterId: string, name: string): () => void {
  const analyser = node.context.createAnalyser();
  analyser.fftSize = 2048;
  node.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  results[name] = 0;
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    const peak = samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
    $<HTMLMeterElement>(meterId).value = peak;
    results[name] = Math.max(results[name] as number, Number(peak.toFixed(4)));
  }, 40);
  return () => {
    clearInterval(timer);
    $<HTMLMeterElement>(meterId).value = 0;
  };
}

// ─── Test 1: capture and network ──────────────────────────────────────────────

interface CaptureTest {
  context: AudioContext;
  link: LoopbackLink;
  toNetwork: AudioNode;
  probe: AudioWorkletNode;
  cleanup: (() => void)[];
}
let captureTest: CaptureTest | null = null;

async function refreshApps(): Promise<void> {
  const fixed = [
    { value: 'all', label: 'All audio' },
    { value: 'foreground', label: 'Foreground app' },
  ];
  try {
    const apps = await api.listApps();
    results.openApps = apps.length;
    fillSelect($('source'), [
      ...fixed,
      ...apps.map((entry) => ({ value: String(entry.pid), label: entry.title })),
    ]);
  } catch (err) {
    fillSelect($('source'), fixed);
    $('capture-status').textContent = `Could not list apps: ${errorText(err)}`;
    results.listAppsError = errorText(err);
  }
}

function selectedSource(): AudioSource {
  const { value } = $<HTMLSelectElement>('source');
  if (value === 'all' || value === 'foreground') return { kind: value };
  return { kind: 'app', pid: Number(value) };
}

function nextPcmPort(): Promise<MessagePort> {
  return new Promise((resolve) => {
    const receive = (event: MessageEvent): void => {
      if (event.source !== window || event.data !== PCM_PORT_MESSAGE) return;
      window.removeEventListener('message', receive);
      resolve(event.ports[0]);
    };
    window.addEventListener('message', receive);
  });
}

function setCaptureButtons(running: boolean): void {
  $<HTMLButtonElement>('start-capture').disabled = running;
  $<HTMLButtonElement>('stop-capture').disabled = !running;
  $<HTMLButtonElement>('measure-delay').disabled = !running;
  for (const id of ['source', 'adapter', 'monitor', 'refresh-apps'])
    $<HTMLSelectElement | HTMLButtonElement>(id).disabled = running;
}

async function startCaptureTest(): Promise<void> {
  const source = selectedSource();
  const address = $<HTMLSelectElement>('adapter').value;
  const latency = Number($<HTMLInputElement>('latency').value);
  results.source = source.kind;
  results.adapter = address;
  delete results.captureStatus;
  delete results.connection;
  delete results.delayMs;
  $<HTMLButtonElement>('start-capture').disabled = true;
  $('capture-status').textContent = 'Starting';

  const context = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
  const link = new LoopbackLink();
  const cleanup: (() => void)[] = [
    () => void api.stopCapture(),
    () => link.close(),
    () => void context.close(),
  ];
  try {
    await context.audioWorklet.addModule(workletUrl);
    const pcm = new AudioWorkletNode(context, 'pcm-source', {
      numberOfInputs: 0,
      outputChannelCount: [2],
    });
    const toNetwork = context.createMediaStreamDestination();
    pcm.connect(toNetwork);
    cleanup.push(showLevel(pcm, 'captured-level', 'capturedPeak'));

    const received = await link.connect(toNetwork.stream, address, latency);
    // Chromium only decodes a remote stream that a media element also plays.
    const element = new Audio();
    element.srcObject = received;
    element.muted = true;
    void element.play();
    cleanup.push(() => { element.srcObject = null; });

    const output = context.createMediaStreamSource(received);
    const probe = new AudioWorkletNode(context, 'onset-probe', { numberOfOutputs: 0 });
    output.connect(probe);
    cleanup.push(showLevel(output, 'received-level', 'receivedPeak'));

    const monitor = $<HTMLSelectElement>('monitor').value;
    if (monitor !== '') {
      await setSink(context, monitor);
      output.connect(context.destination);
    }

    const statsTimer = setInterval(() => void showConnection(link, address), 1000);
    cleanup.push(() => clearInterval(statsTimer));

    const port = nextPcmPort();
    await api.startCapture(source);
    const pcmPort = await port;
    pcm.port.postMessage(pcmPort, [pcmPort]);

    captureTest = { context, link, toNetwork, probe, cleanup };
    setCaptureButtons(true);
  } catch (err) {
    for (const step of cleanup) step();
    setCaptureButtons(false);
    $('capture-status').textContent = `Failed: ${errorText(err)}`;
    results.captureStatus = `failed: ${errorText(err)}`;
  }
}

function stopCaptureTest(): void {
  for (const step of captureTest?.cleanup ?? []) step();
  captureTest = null;
  setCaptureButtons(false);
  $('capture-status').textContent = 'Stopped';
}

async function showConnection(link: LoopbackLink, address: string): Promise<void> {
  const stats = await link.stats();
  const onAdapter = stats.addresses.every((used) => used === address);
  const parts = [onAdapter ? `Only ${address}` : `Wrong adapter: ${stats.addresses.join(' and ')}`];
  if (stats.roundTripMs !== null) parts.push(`ping ${stats.roundTripMs.toFixed(1)} ms`);
  if (stats.jitterBufferMs !== null) parts.push(`buffer ${stats.jitterBufferMs.toFixed(0)} ms`);
  parts.push(`${stats.packetsLost} packets lost`);
  $('connection').textContent = parts.join(', ');
  results.connection = { onAdapter, ...stats };
}

/** Sends a short tone through the link and times its arrival. */
async function measureDelay(): Promise<void> {
  if (!captureTest) return;
  const { context, toNetwork, probe } = captureTest;
  const button = $<HTMLButtonElement>('measure-delay');
  button.disabled = true;
  $('delay').textContent = 'Measuring. Pause other audio.';
  // Captured audio would trigger the probe, so stop it for the measurement.
  await api.stopCapture();
  await new Promise((resolve) => setTimeout(resolve, 600));

  const delays: number[] = [];
  for (let i = 0; i < 5; i++) {
    const sentAt = context.currentTime + 0.1;
    const tone = new OscillatorNode(context, { frequency: 1000 });
    tone.connect(toNetwork);
    const heardAt = await new Promise<number | null>((resolve) => {
      const timeout = setTimeout(() => resolve(null), 1500);
      probe.port.onmessage = ({ data }: MessageEvent<number>) => {
        clearTimeout(timeout);
        resolve(data);
      };
      probe.port.postMessage('arm');
      tone.start(sentAt);
      tone.stop(sentAt + 0.05);
    });
    if (heardAt !== null) delays.push((heardAt - sentAt) * 1000);
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  if (delays.length === 0) {
    $('delay').textContent = 'The test tone did not arrive';
    results.delayMs = null;
  } else {
    const middle = delays.sort((a, b) => a - b)[Math.floor(delays.length / 2)];
    $('delay').textContent = `${middle.toFixed(0)} ms through the link, without capture and playback. Press Stop, then Start, to capture again.`;
    results.delayMs = delays.map((delay) => Math.round(delay));
  }
}

api.onCaptureStatus((status) => {
  const text =
    status.state === 'error'
      ? `Failed: ${status.message}`
      : status.state === 'app-closed'
        ? 'The app was closed'
        : `Capturing${status.title ? ` ${status.title}` : ''}`;
  $('capture-status').textContent = text;
  results.captureStatus = status.state === 'error' ? `failed: ${status.message}` : status.state;
});

// ─── Test 2: microphone into VB-CABLE ─────────────────────────────────────────

let micCleanup: (() => void)[] | null = null;

function setSink(context: AudioContext, deviceId: string): Promise<void> {
  return (context as AudioContext & { setSinkId: (id: string) => Promise<void> }).setSinkId(deviceId);
}

function openInput(deviceId: string): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: { exact: deviceId },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });
}

async function refreshDevices(): Promise<void> {
  try {
    // Windows only reveals device names after a microphone has been opened.
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
  } catch { /* no microphone; outputs can still be listed */ }
  const devices = await navigator.mediaDevices.enumerateDevices();
  const named = (kind: MediaDeviceKind): { value: string; label: string }[] =>
    devices
      .filter((device) => device.kind === kind && device.deviceId !== '')
      .map((device) => ({ value: device.deviceId, label: device.label || 'Unnamed device' }));
  fillSelect($('mic'), named('audioinput').filter(({ label }) => !label.includes('CABLE Output')));
  fillSelect($('monitor'), [{ value: '', label: 'Nothing, show the level only' }, ...named('audiooutput')]);
}

async function findDevice(kind: MediaDeviceKind, name: string): Promise<string | undefined> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  // "Default - CABLE Input" entries follow the Windows default, so skip them.
  return devices.find((device) => device.kind === kind && device.label.startsWith(name))?.deviceId;
}

async function startMicTest(): Promise<void> {
  const cleanup: (() => void)[] = [];
  $<HTMLButtonElement>('start-mic').disabled = true;
  try {
    const cableInput = await findDevice('audiooutput', 'CABLE Input');
    const cableOutput = await findDevice('audioinput', 'CABLE Output');
    results.vbCableFound = Boolean(cableInput && cableOutput);
    if (!cableInput || !cableOutput)
      throw new Error('VB-CABLE was not found. Install it, restart Windows, then try again.');

    const open = async (deviceId: string): Promise<MediaStream> => {
      const stream = await openInput(deviceId);
      cleanup.push(() => stream.getTracks().forEach((track) => track.stop()));
      return stream;
    };
    const context = new AudioContext({ latencyHint: 'interactive' });
    cleanup.push(() => void context.close());
    await setSink(context, cableInput);
    const mic = context.createMediaStreamSource(await open($<HTMLSelectElement>('mic').value));
    mic.connect(context.destination);
    cleanup.push(showLevel(mic, 'mic-level', 'micPeak'));

    // Listen where a game would, which proves the whole path works.
    const cable = context.createMediaStreamSource(await open(cableOutput));
    cleanup.push(showLevel(cable, 'cable-level', 'cablePeak'));

    micCleanup = cleanup;
    $<HTMLButtonElement>('stop-mic').disabled = false;
    $('mic-status').textContent = 'Speak. Both levels should move together.';
    results.micStatus = 'running';
  } catch (err) {
    for (const step of cleanup) step();
    $<HTMLButtonElement>('start-mic').disabled = false;
    $('mic-status').textContent = `Failed: ${errorText(err)}`;
    results.micStatus = `failed: ${errorText(err)}`;
  }
}

function stopMicTest(): void {
  for (const step of micCleanup ?? []) step();
  micCleanup = null;
  $<HTMLButtonElement>('start-mic').disabled = false;
  $<HTMLButtonElement>('stop-mic').disabled = true;
  $('mic-status').textContent = 'Stopped';
}

// ─── Page ─────────────────────────────────────────────────────────────────────

$('refresh-apps').addEventListener('click', () => void refreshApps());
$('start-capture').addEventListener('click', () => void startCaptureTest());
$('stop-capture').addEventListener('click', stopCaptureTest);
$('measure-delay').addEventListener('click', () => void measureDelay());
$('start-mic').addEventListener('click', () => void startMicTest());
$('stop-mic').addEventListener('click', stopMicTest);
$('latency').addEventListener('input', () => {
  const latency = Number($<HTMLInputElement>('latency').value);
  $('latency-value').textContent = `${latency} ms`;
  captureTest?.link.setLatency(latency);
});
$('copy-results').addEventListener('click', async () => {
  const latencyMs = Number($<HTMLInputElement>('latency').value);
  await navigator.clipboard.writeText(JSON.stringify({ ...results, latencyMs }, null, 2));
  $('copy-status').textContent = 'Copied';
});
navigator.mediaDevices.addEventListener('devicechange', () => void refreshDevices());

void (async () => {
  Object.assign(results, await api.getInfo());
  fillSelect(
    $('adapter'),
    (await api.listAdapters()).map(({ name, address }) => ({ value: address, label: `${name} (${address})` }))
  );
  await Promise.all([refreshApps(), refreshDevices()]);
})();
