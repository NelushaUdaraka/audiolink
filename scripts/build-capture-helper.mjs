/**
 * Builds native/capture-helper into native/capture-helper/bin.
 * Needs CMake and the Visual Studio C++ build tools. Windows only.
 */
import { execFileSync } from 'node:child_process';

if (process.platform !== 'win32') {
  console.log('capture-helper: skipped, it only builds on Windows');
  process.exit(0);
}

const source = 'native/capture-helper';
const build = `${source}/build`;
execFileSync('cmake', ['-S', source, '-B', build, '-A', 'x64'], { stdio: 'inherit' });
execFileSync('cmake', ['--build', build, '--config', 'Release'], { stdio: 'inherit' });
