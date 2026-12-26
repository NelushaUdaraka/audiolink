/**
 * Runs the audio routing part of the capture helper on test tones. Windows
 * only, and it needs the outputs and the microphone of VB-CABLE. That card
 * plays on one output at a time, so copies are tested with the microphone.
 */
import { execFileSync, spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const helper = path.resolve('native/capture-helper/bin/capture-helper.exe');
const tone = path.resolve('native/capture-helper/build/test/tone.exe');
const journal = path.join(tmpdir(), 'audiolink-routing-test.txt');
const PLAYED = 0.2;
const OWN_VOLUME = 0.7;

rmSync(journal, { force: true });
const running = new Set();
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function start(program, args) {
  const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  running.add(child);
  child.on('close', () => running.delete(child));
  return child;
}

/** The helper, with the last event of each kind. */
function openRouter() {
  const child = start(helper, ['route', '--journal', journal]);
  const seen = {};
  let rest = '';
  child.stdout.setEncoding('utf8').on('data', (text) => {
    const lines = (rest + text).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      const event = JSON.parse(line);
      seen[event.event] = event;
    }
  });
  const closed = new Promise((resolve) => child.on('close', resolve));
  return {
    seen,
    child,
    closed,
    send: (...lines) => child.stdin.write(`${lines.join('\n')}\n`),
    app: () => seen.apps?.apps.find((entry) => entry.path.endsWith('tone.exe')),
    cable: (input, device) => seen.levels?.cables.find(([from, to]) => from === input && to === device)?.[2] ?? 0,
    state: (input) => seen.state?.inputs.find((entry) => entry.id === input)?.state,
  };
}

const failures = [];
async function expect(name, check, describe, milliseconds = 6000) {
  const end = Date.now() + milliseconds;
  let ok = check();
  while (!ok && Date.now() < end) {
    await wait(50);
    ok = check();
  }
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(describe())}`);
  if (!ok) failures.push(name);
}
const near = (value, wanted) => Math.abs(value - wanted) < 0.02;

try {
  let app = start(tone, ['follow', '1000', String(OWN_VOLUME)]);
  let router = openRouter();
  await expect('finds the app and its volume', () => router.app()?.playing && near(router.app().volume, OWN_VOLUME), router.app);
  const first = router.app().output;
  const second = router.seen.devices.outputs.find(({ id }) => id !== first).id;
  const microphone = router.seen.devices.microphones[0].id;
  const input = `input\ta\tapp\t${tone}`;
  const cable = (device, volume, muted = 0, from = 'a') => `cable\t${from}\t${device}\t${volume}\t${muted}`;

  router.send('levels\t1', input, cable(first, 1), 'apply');
  await expect('main cable at full volume', () => near(router.cable('a', first), PLAYED) && near(router.app().volume, 1), () => router.cable('a', first));
  router.send(input, cable(first, 0.3), 'apply');
  await expect('main cable at 30%', () => near(router.cable('a', first), 0.3 * PLAYED) && near(router.app().volume, 0.3), () => router.cable('a', first));
  const loud = start(tone, ['follow', '700', '1']);
  await wait(2000);
  await expect('another process of the app gets the same volume', () => near(router.cable('a', first), 0.3 * PLAYED), () => router.cable('a', first));
  loud.kill();
  router.send(input, cable(second, 0.5), 'apply');
  await expect('moves to the second output', () => router.app().output === second && router.state('a') === 'ok', router.app);
  router.send(input, cable(second, 0.5, 1), cable(first, 0.5), 'apply');
  await expect('a muted main cable hands over', () => router.app().output === first, router.app);
  router.send(input, 'apply');
  await expect('an app without cables is silent', () => router.app().volume === 0, router.app);
  router.send(input, cable('missing', 1), 'apply');
  await expect('an app without its device is heard', () => router.app().volume > 0, router.app);

  console.log('An output is unplugged and comes back');
  const connected = () => router.seen.devices.outputs.some(({ id }) => id === second);
  router.send(input, cable(second, 0.4), 'apply');
  await expect('plays there', () => router.app().output === second && near(router.app().volume, 0.4), router.app);
  execFileSync(tone, ['disable', second]);
  await expect('Windows removes the output', () => !connected(), () => router.seen.devices.outputs.length);
  await expect('plays on the Windows default without it', () => router.app()?.output === first, router.app, 10000);
  execFileSync(tone, ['enable', second]);
  await expect('plays there again by itself', () => connected() && router.app()?.output === second && near(router.app().volume, 0.4), router.app, 10000);

  console.log('AudioLink closes');
  router.send(input, cable(second, 0.4), 'apply');
  await expect('moved again', () => router.app().output === second, router.app);
  router.child.stdin.end();
  await Promise.race([router.closed, wait(5000)]);
  if (running.has(router.child)) failures.push('did not stop when stdin closed');
  router = openRouter();
  await expect('output and volume are back', () => router.app()?.output === first && near(router.app().volume, OWN_VOLUME), router.app);

  console.log('The helper crashes');
  router.send(input, cable(second, 0.4), 'apply');
  await expect('moved again', () => router.app().output === second && near(router.app().volume, 0.4), router.app);
  router.child.kill();
  await router.closed;
  router = openRouter();
  await expect('output and volume are back', () => router.app()?.output === first && near(router.app().volume, OWN_VOLUME), router.app);
  await expect('nothing is left to put back', () => router.seen.pending?.count === 0, () => router.seen.pending, 12000);

  console.log('An app that picks its own output');
  app.kill();
  await wait(500);
  app = start(tone, ['media', '1000']);
  await expect('finds the app', () => router.app()?.playing, router.app);
  router.send(input, cable(second, 1), 'apply');
  await expect('says that it stays', () => router.state('a') === 'own-output', () => router.seen.state);
  await expect('says that the other output is in use', () => router.seen.state.outputs[0]?.state === 'in-use', () => router.seen.state);
  app.kill();
  await expect('says that it closed', () => router.state('a') === 'not-running', () => router.seen.state);

  console.log('A microphone, which hears the output that it plays on');
  app = start(tone, ['follow', '1000']);
  router.send('apply');
  await expect('the app is back on its own output', () => router.app()?.output === first, router.app);
  router.send('levels\t1', `input\tm\tmic\t${microphone}`, cable(first, 0.5, 0, 'm'), 'apply');
  await expect('plays', () => router.cable('m', first) > 0.05, () => [router.cable('m', first), router.seen.state]);
  router.send(`input\tm\tmic\t${microphone}`, cable(first, 0.5, 1, 'm'), 'apply');
  await expect('is silent when muted', () => router.cable('m', first) === 0, () => router.cable('m', first));
  router.child.stdin.end();
  await router.closed;

  // Windows remembers the volume of this app, and the next test needs the full one.
  app.kill();
  start(tone, ['follow', '1000', '1']);
  await wait(2000);
} catch (error) {
  failures.push(String(error.stack));
} finally {
  await wait(500);
  for (const child of running) child.kill();
}
if (failures.length > 0) {
  console.error(`Routing checks failed:\n${failures.join('\n')}`);
  process.exitCode = 1;
}
