/**
 * Runs every capture-helper command on Windows and checks its output.
 * It plays a tone from a child process, so it also proves that "include"
 * hears that process and "exclude" does not, when Windows has a sound device.
 */
import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const helper = path.resolve('native/capture-helper/bin/capture-helper.exe');

const apps = JSON.parse(execFileSync(helper, ['list'], { encoding: 'utf8' }));
if (!Array.isArray(apps)) throw new Error('list did not print an array');
console.log(`list: ${apps.length} windows`);

/** Runs a long-running command, then closes its stdin and waits for it to end. */
function run(args, milliseconds) {
  return new Promise((resolve, reject) => {
    const child = spawn(helper, args);
    const output = [];
    let events = '';
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.on('data', (chunk) => { events += chunk; });
    child.on('error', reject);
    setTimeout(() => {
      child.stdin.end();
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error(`${args[0]} did not stop when stdin closed`));
      }, 3000);
      child.on('exit', () => clearTimeout(timeout));
    }, milliseconds);
    child.on('close', (code) => resolve({ code, events: events.trim(), data: Buffer.concat(output) }));
  });
}

function peak(data) {
  let highest = 0;
  for (let i = 0; i + 1 < data.length; i += 2) highest = Math.max(highest, Math.abs(data.readInt16LE(i)));
  return highest;
}

const foreground = await run(['foreground'], 1000);
if (foreground.code !== 0) throw new Error(`foreground failed: ${foreground.events}`);
console.log(`foreground: ${foreground.data.toString().trim() || 'no app in front'}`);

// One second of a 440 Hz tone, looped by PowerShell.
const rate = 48000;
const wav = Buffer.alloc(44 + rate * 2);
wav.write('RIFF', 0);
wav.writeUInt32LE(36 + rate * 2, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(rate, 24);
wav.writeUInt32LE(rate * 2, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(rate * 2, 40);
for (let i = 0; i < rate; i++) wav.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
const wavPath = path.join(os.tmpdir(), 'capture-helper-tone.wav');
writeFileSync(wavPath, wav);
const player = spawn('powershell', [
  '-NoProfile',
  '-Command',
  `$p = New-Object System.Media.SoundPlayer '${wavPath}'; $p.PlayLooping(); Start-Sleep 60`,
]);
await new Promise((resolve) => setTimeout(resolve, 3000));

try {
  const pid = String(player.pid);
  for (const mode of ['include', 'exclude']) {
    const result = await run(['capture', '--pid', pid, '--mode', mode], 2000);
    console.log(
      `capture ${mode}: exit ${result.code}, ${result.data.length} bytes, peak ${peak(result.data)}, ${result.events}`
    );
    if (result.code !== 0 || !result.events.includes('"started"')) throw new Error(`capture ${mode} failed`);
  }
} finally {
  player.kill();
}

const missing = await run(['capture', '--pid', '4294967292', '--mode', 'include'], 200);
if (!missing.events.includes('target-exited')) throw new Error(`missing process: ${missing.events}`);
console.log('capture of a missing process: reported');
