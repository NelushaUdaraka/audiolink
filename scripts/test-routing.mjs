/**
 * Runs the audio routing test on a tone. Windows only, and it needs two output
 * devices. The tone moves with its output setting, as most apps do.
 */
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';

const folder = path.resolve('native/capture-helper/build/test');
const tone = spawn(path.join(folder, 'tone.exe'), ['follow', '1000'], { stdio: ['ignore', 'inherit', 'inherit'] });
try {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const { status } = spawnSync(path.join(folder, 'routing-test.exe'), ['--auto', String(tone.pid)], {
    stdio: 'inherit',
    timeout: 60000,
  });
  process.exitCode = status ?? 1;
} finally {
  tone.kill();
}
