import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  AwarenessObserver,
  CAPRI_APP_IDS,
} from '../../../apps/desktop/main/initiative/awareness-observer.mjs';
import { ensureAwareness } from '../../../integrations/awareness/provision.mjs';

function helper() {
  const calls = [];
  let child;
  const spawnImpl = (binary, args, options) => {
    child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill() {
        this.killed = true;
      },
    });
    child.input = '';
    child.stdin.on('data', (chunk) => (child.input += chunk));
    calls.push({ binary, args, options });
    return child;
  };
  const observer = new AwarenessObserver({ binary: '/overlay', spawnImpl, env: {} });
  const send = (value) =>
    child.stdout.write((typeof value === 'string' ? value : JSON.stringify(value)) + '\n');
  return { observer, calls, send, child: () => child };
}
const ready = {
  type: 'ready',
  source: 'linux-desktop',
  capturesImages: false,
  capturesTitles: false,
  foreground: 'plasma',
  idle: true,
  session: true,
};
const event = (kind, extra = {}) => ({
  schemaVersion: 1,
  source: 'linux-desktop',
  kind,
  id: `1-2-${kind}`,
  timestamp: Date.now(),
  confidence: 1,
  ...extra,
});

test('awareness starts the overlay helper and passes Capri’s own process and app ids', async () => {
  const { observer, calls, send, child } = helper();
  const starting = observer.start({ ignoredProcessIds: [4242] });
  assert.deepEqual(calls[0].args, ['awareness']);
  assert.equal(calls[0].binary, '/overlay');
  send(ready);
  const snapshot = await starting;
  assert.equal(snapshot.active, true);
  assert.deepEqual(snapshot.sources, { foreground: 'plasma', idle: true, session: true });
  assert.deepEqual(JSON.parse(child().input), {
    ignoredProcessIds: [4242],
    ignoredAppIds: [...CAPRI_APP_IDS],
  });
  observer.stop();
  assert.equal(observer.status, 'off');
});

test('validated events become observations and browser title changes become tab changes', async () => {
  const { observer, send } = helper();
  const starting = observer.start();
  send(ready);
  await starting;
  const seen = [];
  observer.on('observation', (value) => seen.push(value));
  observer.on('browser-tab-changed', (value) => seen.push(value));
  send(
    event('app.foreground', {
      processName: 'org.mozilla.Firefox',
      processId: 0,
      fullscreen: false,
      windowId: '3',
    }),
  );
  send(event('browser.tab-changed', { processName: 'Firefox', windowId: '3' }));
  send(event('session.lock'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(seen[0].kind, 'app.foreground');
  assert.equal(seen[0].processName, 'org.mozilla.firefox');
  assert.equal(seen[0].windowId, '3');
  assert.deepEqual(seen[1], { windowId: '3', processName: 'firefox' });
  assert.equal(seen[2].kind, 'session.lock');
  observer.stop();
});

test('events before ready, invalid events and a lost helper fail awareness without retrying', async () => {
  for (const before of [event('user.idle'), { ...ready, capturesTitles: true }, 'not json']) {
    const { observer, send } = helper();
    const starting = observer.start();
    send(before);
    await assert.rejects(starting);
    assert.equal(observer.status, 'failed');
    assert.equal(observer.snapshot().lastFailure.phase, 'startup');
  }
  const none = helper();
  const starting = none.observer.start();
  none.send({ ...ready, foreground: null, idle: false, session: false });
  // The failure event reports it; the start promise only aborts, as on Windows.
  await assert.rejects(starting);
  assert.match(none.observer.snapshot().lastFailure.message, /No desktop event source/);

  const running = helper();
  const started = running.observer.start();
  running.send(ready);
  await started;
  const failures = [];
  running.observer.on('failure', (message) => failures.push(message));
  running.send(event('app.foreground', { processName: 'kitty', processId: -1, fullscreen: false }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(running.observer.status, 'failed');
  assert.equal(running.observer.snapshot().lastFailure.phase, 'running');
  assert.equal(failures.length, 1);

  const closed = helper();
  const open = closed.observer.start();
  closed.send(ready);
  await open;
  closed.child().emit('close');
  assert.equal(closed.observer.status, 'failed');
});

test('stopping cancels a pending start and closes the helper’s stdin', async () => {
  const { observer, child } = helper();
  const starting = observer.start();
  observer.stop();
  await assert.rejects(starting, { name: 'AbortError' });
  assert.equal(child().stdin.writableEnded, true);
  child().emit('close');
  assert.equal(observer.status, 'off', 'a helper closed by stop is not a failure');
});

test('awareness needs the built overlay', () => {
  assert.throws(() => ensureAwareness({ binary: null }), /npm run overlay:build/);
  assert.equal(ensureAwareness({ binary: '/overlay' }), '/overlay');
  assert.throws(() => new AwarenessObserver().start(), /overlay:build/);
});
