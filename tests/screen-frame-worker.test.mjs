// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  ScreenFrameWorker,
  grimScale,
  waylandDisplay,
} from '../apps/desktop/screen-frame-worker.mjs';

function png(width, height) {
  const bytes = Buffer.alloc(40);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  bytes.write('IHDR', 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function fakeGrim({ output = png(1280, 720), code = 0, hang = false } = {}) {
  const calls = [];
  const spawnImpl = (file, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.killed = false;
    child.kill = () => {
      child.killed = true;
    };
    calls.push({ file, args, env: options.env, child });
    if (!hang)
      setImmediate(() => {
        child.stdout.end(output);
        child.stdout.on('end', () => child.emit('close', code));
        child.stdout.resume();
      });
    return child;
  };
  return { calls, spawnImpl };
}

const worker = (fake, options = {}) =>
  new ScreenFrameWorker({
    spawnImpl: fake.spawnImpl,
    env: { PATH: '' },
    grim: '/usr/bin/grim',
    display: 'wayland-1',
    ...options,
  });

test('grim captures a region in logical coordinates, scaled to the limit', async () => {
  const fake = fakeGrim();
  const frame = await worker(fake).frame({
    region: { x: -1920, y: 0, width: 1920, height: 1080 },
    limit: { width: 1280, height: 800 },
  });
  assert.deepEqual(fake.calls[0].args, [
    '-t',
    'png',
    '-l',
    '1',
    '-s',
    '0.6666',
    '-g',
    '-1920,0 1920x1080',
    '-',
  ]);
  assert.equal(fake.calls[0].env.WAYLAND_DISPLAY, 'wayland-1');
  assert.deepEqual(
    { width: frame.width, height: frame.height, bounds: frame.bounds },
    { width: 1280, height: 720, bounds: { x: -1920, y: 0, width: 1920, height: 1080 } },
  );
  assert.equal(grimScale({ width: 1000, height: 500 }, { width: 2000, height: 2000 }), 1);
});

test('invalid requests, window handles and a missing compositor fail without spawning', async () => {
  const fake = fakeGrim();
  const capture = worker(fake);
  assert.throws(() => capture.frame({ region: { x: 0, y: 0, width: 0, height: 10 } }), /Invalid/);
  assert.throws(
    () => capture.frame({ region: { x: 0.5, y: 0, width: 10, height: 10 } }),
    /Invalid/,
  );
  assert.throws(() => capture.frame({ ownedWindow: '42' }), /not available on Linux/);
  assert.throws(() => worker(fake, { display: null }).frame({}), /not available on Linux/);
  assert.throws(() => worker(fake, { grim: null }).frame({}), /not available on Linux/);
  assert.equal(fake.calls.length, 0);
});

test('a failed, oversized or non-PNG capture is rejected', async () => {
  await assert.rejects(worker(fakeGrim({ code: 1 })).frame({}), /refused/);
  await assert.rejects(worker(fakeGrim({ output: Buffer.from('not a png') })).frame({}));
  await assert.rejects(
    worker(fakeGrim({ output: png(1281, 720) })).frame({
      region: { x: 0, y: 0, width: 1281, height: 720 },
      limit: { width: 1280, height: 800 },
    }),
    /limits/,
  );
});

test('cancelling or disposing stops grim', async () => {
  const fake = fakeGrim({ hang: true });
  const capture = worker(fake);
  const controller = new AbortController();
  const pending = capture.frame({ signal: controller.signal });
  await new Promise(setImmediate);
  controller.abort(new Error('stop'));
  await assert.rejects(pending, /stop/);
  assert.equal(fake.calls[0].child.killed, true);
  capture.dispose();
  assert.throws(() => capture.frame({}), /closed/);
});

test('the Wayland socket is found even when Capri runs under XWayland', () => {
  const socket = { isSocket: () => true },
    file = { isSocket: () => false };
  const fs = {
    list: () => ['wayland-1.lock', 'wayland-1', 'wayland-0', 'pipewire-0'],
    stat: (name) => (name.endsWith('.lock') ? file : socket),
  };
  assert.equal(waylandDisplay({ WAYLAND_DISPLAY: 'wayland-5' }, fs), 'wayland-5');
  assert.equal(waylandDisplay({ XDG_RUNTIME_DIR: '/run/user/1000' }, fs), 'wayland-0');
  assert.equal(waylandDisplay({}, fs), null);
  assert.equal(
    waylandDisplay(
      { XDG_RUNTIME_DIR: '/run/user/1000' },
      { list: () => ['wayland-0'], stat: () => file },
    ),
    null,
  );
});
