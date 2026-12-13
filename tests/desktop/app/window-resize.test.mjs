// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { ResizeTracker } from '../../../apps/desktop/main/app/window-resize.mjs';

function setup() {
  let clock = 0;
  let size = [480, 660];
  const listeners = {};
  const timers = new Map();
  let nextTimer = 1;
  const window = {
    on: (event, listener) => (listeners[event] = listener),
    off: (event) => delete listeners[event],
    isDestroyed: () => false,
    getSize: () => size,
    setBounds: (bounds) => (size = [bounds.width, bounds.height]),
  };
  const reports = [];
  const tracker = new ResizeTracker({
    window,
    onUserResize: (value) => reports.push(value),
    now: () => clock,
    setTimer: (callback, delay) => {
      const id = nextTimer++;
      timers.set(id, { callback, at: clock + delay });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
  });
  const advance = (ms) => {
    clock += ms;
    for (const [id, timer] of [...timers])
      if (timer.at <= clock) {
        timers.delete(id);
        timer.callback();
      }
  };
  // The compositor (or Capri) changes the size, then Electron emits 'resize'.
  const resize = (width, height) => {
    size = [width, height];
    listeners.resize?.();
  };
  return { tracker, window, reports, advance, resize, listeners };
}

test("Capri's own setBounds is not reported as the user's", () => {
  const { tracker, window, reports, advance, listeners } = setup();
  advance(1000);
  tracker.setBounds(window, { x: 0, y: 0, width: 500, height: 600 }, false);
  listeners.resize();
  advance(1000);
  assert.deepEqual(reports, []);
});

test('a compositor resize is reported once it settles, with the final size', () => {
  const { reports, advance, resize } = setup();
  advance(1000);
  resize(480, 640);
  advance(100);
  resize(480, 600);
  advance(100);
  resize(500, 580);
  assert.deepEqual(reports, [], 'nothing is reported while the size is still changing');
  advance(300);
  assert.deepEqual(reports, [{ width: 500, height: 580 }]);
});

test('a size adjusted right after Capri asked for one is still hers', () => {
  const { tracker, window, reports, advance, resize } = setup();
  advance(1000);
  tracker.setBounds(window, { width: 300, height: 300 });
  // The minimum size raised her request.
  resize(380, 520);
  advance(1000);
  assert.deepEqual(reports, []);
});

test('animation frames are matched in order and stale marks expire', () => {
  const { tracker, window, reports, advance, resize } = setup();
  advance(1000);
  for (const height of [650, 620, 590]) tracker.expect({ width: 480, height });
  // Intermediate frames may coalesce into the last one.
  resize(480, 590);
  advance(2000);
  // A later user resize to a size Capri once asked for is the user's.
  resize(480, 650);
  advance(300);
  assert.deepEqual(reports, [{ width: 480, height: 650 }]);
  void window;
});

test("Capri's resize overrides a user resize that is still settling", () => {
  const { tracker, window, reports, advance, resize } = setup();
  advance(1000);
  resize(480, 600);
  advance(100);
  tracker.setBounds(window, { width: 480, height: 660 });
  advance(1000);
  assert.deepEqual(reports, []);
});

test('dispose stops listening', () => {
  const { tracker, reports, advance, resize, listeners } = setup();
  tracker.dispose();
  assert.equal(listeners.resize, undefined);
  advance(1000);
  resize(400, 600);
  advance(1000);
  assert.deepEqual(reports, []);
});
