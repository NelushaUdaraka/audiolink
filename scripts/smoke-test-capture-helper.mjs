/**
 * Runs every capture-helper command on Windows and checks its output.
 * With --sound it also plays tones the way calls and other apps do and checks
 * which of them are captured. That needs a sound device and changes its volume.
 */
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';

const helper = path.resolve('native/capture-helper/bin/capture-helper.exe');

const apps = JSON.parse(execFileSync(helper, ['list'], { encoding: 'utf8' }));
if (!Array.isArray(apps)) throw new Error('list did not print an array');
console.log(`list: ${apps.length} windows`);

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Runs a long-running command, then closes its stdin and waits for it to end. */
async function run(args, milliseconds, meanwhile = () => {}) {
  const child = spawn(helper, args);
  const output = [];
  let events = '';
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.on('data', (chunk) => { events += chunk; });
  const closed = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  await meanwhile();
  await wait(milliseconds);
  child.stdin.end();
  const timeout = setTimeout(() => child.kill(), 3000);
  const code = await closed;
  clearTimeout(timeout);
  if (code === null) throw new Error(`${args[0]} did not stop when stdin closed`);
  return { code, events: events.trim(), data: Buffer.concat(output) };
}

const foreground = await run(['foreground'], 1000);
if (foreground.code !== 0) throw new Error(`foreground failed: ${foreground.events}`);
console.log(`foreground: ${foreground.data.toString().trim() || 'no app in front'}`);

const missing = await run(['capture', '--pid', '4294967292', '--mode', 'include'], 200);
if (!missing.events.includes('target-exited')) throw new Error(`missing process: ${missing.events}`);
console.log('capture of a missing process: reported');

if (process.argv.includes('--sound')) await testSound();

async function testSound() {
  const tone = path.resolve('native/capture-helper/build/test/tone.exe');
  const CALL = 440;
  const MEDIA = 1000;
  const PLAYED = 0.2;
  const players = new Set();
  const play = (kind, frequency) => {
    const player = spawn(tone, [kind, String(frequency)], { stdio: ['ignore', 'inherit', 'inherit'] });
    players.add(player);
    return player;
  };
  const stopPlayers = () => {
    for (const player of players) player.kill();
    players.clear();
  };
  const setVolume = (value) => console.log(execFileSync(tone, ['volume', value], { encoding: 'utf8' }).trim());

  /** Level of one frequency in the last second. */
  const level = (data, frequency) => {
    const frames = Math.min(48000, Math.floor(data.length / 4));
    const first = Math.floor(data.length / 4) - frames;
    let re = 0;
    let im = 0;
    for (let i = 0; i < frames; i++) {
      const sample = data.readInt16LE((first + i) * 4) / 32768;
      re += sample * Math.cos((2 * Math.PI * frequency * i) / 48000);
      im += sample * Math.sin((2 * Math.PI * frequency * i) / 48000);
    }
    return (2 * Math.hypot(re, im)) / Math.max(frames, 1);
  };

  const failures = [];
  const scenario = async (name, expected, { players: start, target, mode = 'exclude', volume = '0', milliseconds = 4000, meanwhile }) => {
    setVolume('unmute');
    setVolume(volume);
    const started = start.map(([kind, frequency]) => play(kind, frequency));
    // Stands in for AudioLink when it plays nothing itself.
    const idle = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    players.add(idle);
    await wait(1000);
    const pid = target === undefined ? idle.pid : started[target].pid;
    const { code, events, data } = await run(['capture', '--pid', String(pid), '--mode', mode], milliseconds, () => meanwhile?.(started));
    if (events.includes('DBG')) console.log(`DBG raw peak ${new Int16Array(data.buffer, data.byteOffset, data.length >> 1).reduce((m, v) => Math.max(m, Math.abs(v)), 0)}\n${events}`); // DEBUG
    stopPlayers();
    const states = [...events.matchAll(/"state":"(\w+)"/g)].map(([, state]) => state);
    const result = { call: level(data, CALL), media: level(data, MEDIA), states: states.join(' ') };
    const near = (value, wanted) => (wanted ? Math.abs(value / PLAYED - 1) < 0.15 : value < 0.002);
    const ok = code === 0 && near(result.call, expected.call) && near(result.media, expected.media) && result.states === expected.states;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: call ${result.call.toFixed(4)}, media ${result.media.toFixed(4)}, states "${result.states}", ${data.length} bytes`);
    if (!ok) failures.push(`${name}, expected ${JSON.stringify(expected)}, events ${events}`);
  };

  try {
    const both = [['call', CALL], ['media', MEDIA]];
    await scenario('only media', { call: false, media: true, states: '' }, { players: [['media', MEDIA]] });
    await scenario('only a call', { call: true, media: false, states: 'sent' }, { players: [['call', CALL]] });
    await scenario('call and media', { call: true, media: true, states: 'sent' }, { players: both });
    await scenario('call at low volume', { call: true, media: true, states: 'sent' }, { players: both, volume: '-30' });
    await scenario('call while muted', { call: false, media: true, states: 'muted' }, {
      players: both,
      meanwhile: () => setVolume('mute'),
    });
    await scenario('unmuted during a call', { call: true, media: true, states: 'muted sent' }, {
      players: both,
      meanwhile: async () => {
        setVolume('mute');
        await wait(4000);
        setVolume('unmute');
      },
    });
    await scenario('call ends', { call: false, media: true, states: 'sent none' }, {
      players: both,
      meanwhile: async ([call]) => {
        await wait(3000);
        call.kill();
      },
    });
    await scenario('own sound on the same device', { call: false, media: false, states: 'shared' }, { players: both, target: 1 });
    await scenario('one app with a call', { call: false, media: false, states: 'app' }, { players: both, target: 0, mode: 'include' });
    await scenario('one app with media', { call: false, media: true, states: '' }, { players: both, target: 1, mode: 'include' });
  } finally {
    stopPlayers();
  }
  if (failures.length > 0) throw new Error(`Sound checks failed:\n${failures.join('\n')}`);
}
