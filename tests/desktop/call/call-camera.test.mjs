// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import {
  CAMERA_FRAME_BYTES,
  CAMERA_RUNTIME_FOLDER,
  CALL_CAMERA_FILES,
  CAMERA_LICENSE_FILE,
} from '../../../apps/desktop/main/call/call-camera-protocol.mjs';
import { CallCamera } from '../../../apps/desktop/main/call/call-camera.mjs';
import {
  CAMERA_BUNDLES_FOLDER,
  readCameraBundleReceipt,
} from '../../../apps/desktop/main/call/camera-bundle.mjs';
import { cameraI420 } from '../../../apps/desktop/renderer/windows/main/call-camera-frame.mjs';
import { temporaryFolders } from '../../helpers/temporary-folders.mjs';

const temp = temporaryFolders('capri-camera-test-');

function bundle(folder) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, CAMERA_LICENSE_FILE), 'Camera license fixture.');
  for (const name of CALL_CAMERA_FILES) {
    const pe = Buffer.alloc(128);
    pe.writeUInt16LE(0x5a4d, 0);
    pe.writeUInt32LE(64, 0x3c);
    pe.writeUInt32LE(0x4550, 64);
    pe.writeUInt16LE(name.endsWith('-x86.dll') ? 0x014c : 0x8664, 68);
    pe.writeUInt16LE(name.endsWith('.dll') ? 0x2000 : 0, 86);
    writeFileSync(path.join(folder, name), pe);
  }
}

test('camera frame converts RGB to independent I420 luminance and chroma planes', () => {
  const rgba = Uint8Array.from([
    255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
  ]);
  const converted = cameraI420(rgba, new Uint8Array(6), 2, 2);
  assert.deepEqual([...converted], [82, 144, 41, 235, 128, 128]);
});

test('camera starts only after opt-in and emits only full frames until stopped', async () => {
  const root = temp();
  bundle(path.join(root, CAMERA_RUNTIME_FOLDER));
  const fake = new EventEmitter();
  fake.stdout = new PassThrough();
  fake.stdin = new PassThrough();
  const published = [];
  fake.stdin.on('data', (bytes) => published.push(bytes));
  fake.stdin.on('end', () => fake.emit('close', 0));
  const states = [];
  let starts = 0;
  const camera = new CallCamera({
    root,
    supported: true,
    notify: (state) => states.push(state),
    spawnProcess(executable, args) {
      starts++;
      assert.equal(executable, path.join(root, CAMERA_RUNTIME_FOLDER, CALL_CAMERA_FILES[0]));
      assert.deepEqual(args, []);
      queueMicrotask(() => fake.stdout.write('READY\n'));
      return fake;
    },
  });
  assert.equal(camera.snapshot().enabled, false);
  const frame = new Uint8Array(CAMERA_FRAME_BYTES);
  assert.equal(camera.frame(frame), false);
  assert.equal(starts, 0);
  const results = await Promise.all([camera.setEnabled(true), camera.setEnabled(true)]);
  assert.ok(results.every(({ enabled, pending }) => enabled && !pending));
  assert.equal(starts, 1);
  assert.equal(camera.frame(new Uint8Array(8)), false);
  assert.equal(camera.frame(frame), true);
  assert.equal(camera.frame(frame), false);
  assert.equal(published.length, 1);
  assert.equal((await camera.stop()).enabled, false);
  assert.equal(camera.frame(frame), false);
  assert.ok(states.some(({ pending }) => pending));
});

test('native registration failure returns a recoverable camera error', async () => {
  const root = temp();
  bundle(path.join(root, CAMERA_RUNTIME_FOLDER));
  const camera = new CallCamera({
    root,
    supported: true,
    spawnProcess() {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stdin = new PassThrough();
      queueMicrotask(() => {
        child.stdout.write('REGISTRATION_FAILED\n');
        child.emit('close', 4);
      });
      return child;
    },
  });
  assert.deepEqual(await camera.setEnabled(true), {
    supported: true,
    enabled: false,
    pending: false,
    error: 'Capri Camera could not start.',
  });
});
