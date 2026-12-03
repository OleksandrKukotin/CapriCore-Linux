// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  LayerOverlayHost,
  encodeFrame,
  inputRects,
  layerOverlayBinary,
  layerOverlayScreen,
  layerOverlayWindowClass,
} from '../../../apps/desktop/main/app/layer-overlay.mjs';
import { spriteDragBounds, spriteDragHit } from '../../../apps/desktop/main/app/geometry.mjs';

/** Decode the frames written to the overlay's stdin. */
function decode(buffer) {
  const frames = [];
  for (let at = 0; at < buffer.length; ) {
    const length = buffer.readUInt32LE(at);
    const header = JSON.parse(buffer.subarray(at + 4, at + 4 + length));
    const bytes = header.bytes ?? 0;
    frames.push({ header, payload: buffer.subarray(at + 4 + length, at + 4 + length + bytes) });
    at += 4 + length + bytes;
  }
  return frames;
}

function fakeOverlay() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  const written = [];
  child.stdin.on('data', (chunk) => written.push(chunk));
  const host = new LayerOverlayHost({ binary: '/overlay', spawnImpl: () => child });
  return {
    host,
    child,
    frames: () => decode(Buffer.concat(written)),
    event: (value) => child.stdout.write(JSON.stringify(value) + '\n'),
  };
}

class FakePage extends EventEmitter {
  static last;
  constructor(options) {
    super();
    this.options = options;
    this.id = 7;
    this.destroyed = false;
    this.size = null;
    this.webContents = Object.assign(new EventEmitter(), {
      input: [],
      setFrameRate: (rate) => (this.rate = rate),
      sendInputEvent: (event) => this.webContents.input.push(event),
      invalidate: () => (this.invalidated = true),
    });
    FakePage.last = this;
  }
  loadURL() {
    return Promise.resolve();
  }
  setContentSize(width, height) {
    this.size = { width, height };
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
    this.emit('closed');
  }
}

/** A NativeImage stand-in whose crop yields a solid patch of the given size. */
const image = {
  crop: ({ width, height }) => ({
    getSize: () => ({ width, height }),
    toBitmap: () => Buffer.alloc(width * height * 4, 9),
  }),
};
const tick = () => new Promise(setImmediate);

test('frames carry a length, a JSON header and the exact payload', () => {
  const [length, json, payload] = encodeFrame({ type: 'patch', id: 1 }, Buffer.alloc(8, 1));
  assert.equal(length.readUInt32LE(), json.length);
  assert.deepEqual(JSON.parse(json), { type: 'patch', id: 1, bytes: 8 });
  assert.equal(payload.length, 8);
  assert.equal(encodeFrame({ type: 'quit' }).length, 2);
});

test('input rectangles are rounded outward and clipped to the surface', () => {
  assert.deepEqual(
    inputRects(
      [
        { x: -5.5, y: 10.2, width: 20, height: 5.1 },
        { x: 1900, y: 1070, width: 100, height: 100 },
        { x: 3000, y: 0, width: 10, height: 10 },
        { x: NaN, y: 0, width: 1, height: 1 },
        false,
      ],
      { width: 1920, height: 1080 },
    ),
    [
      { x: 0, y: 10, width: 15, height: 6 },
      { x: 1900, y: 1070, width: 20, height: 10 },
    ],
  );
});

test('the overlay binary is used only when it is executable', () => {
  assert.equal(
    layerOverlayBinary('/capri', { access: () => {} }),
    '/capri/apps/overlay/target/release/capri-overlay',
  );
  assert.equal(
    layerOverlayBinary('/capri', {
      access: () => {
        throw new Error('missing');
      },
    }),
    null,
  );
  assert.equal(new LayerOverlayHost({ binary: null }).available, false);
});

test('a window opens a surface on its output and streams painted regions with its offset', async () => {
  const overlay = fakeOverlay();
  const Window = layerOverlayWindowClass(overlay.host, FakePage);
  // A work area 30 px below the output's top edge, as with a panel.
  const window = new Window({ x: 0, y: 30, width: 1920, height: 1050, webPreferences: {} });
  assert.equal(FakePage.last.options.webPreferences.offscreen, true);
  assert.equal(FakePage.last.options.show, false);
  assert.equal(FakePage.last.rate, 30);
  window.showInactive();
  overlay.event({ type: 'ready', outputs: [{ x: 0, y: 0, width: 1920, height: 1080 }] });
  await tick();
  overlay.event({
    type: 'configured',
    id: window.surfaceId,
    width: 1920,
    height: 1080,
    output: { x: 0, y: 0, width: 1920, height: 1080 },
  });
  await tick();
  assert.equal(FakePage.last.invalidated, true, 'a new surface gets a full repaint');
  window.webContents.emit('paint', {}, { x: 10, y: 20, width: 4, height: 2 }, image);
  window.setInputRegion([{ x: 100, y: 100, width: 50, height: 80 }]);
  window.setInputRegion([{ x: 100, y: 100, width: 50, height: 80 }]);
  await tick();
  const frames = overlay.frames();
  assert.deepEqual(frames[0].header, {
    type: 'open',
    id: window.surfaceId,
    output: { x: 0, y: 30, width: 1920, height: 1050 },
  });
  assert.deepEqual(frames[1].header, {
    type: 'patch',
    id: window.surfaceId,
    x: 10,
    y: 50,
    width: 4,
    height: 2,
    bytes: 32,
  });
  assert.equal(frames[1].payload.length, 32);
  assert.deepEqual(frames[2].header, {
    type: 'input',
    id: window.surfaceId,
    rects: [{ x: 100, y: 130, width: 50, height: 80 }],
  });
  assert.equal(frames.length, 3, 'an unchanged input region is not resent');
});

test('pointer events become page mouse input and the cursor the screen reports', async () => {
  const overlay = fakeOverlay();
  const Window = layerOverlayWindowClass(overlay.host, FakePage);
  const window = new Window({ x: 1920, y: 30, width: 1280, height: 994 });
  const screen = layerOverlayScreen(
    { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getAllDisplays: () => ['display'] },
    overlay.host,
  );
  window.showInactive();
  overlay.event({ type: 'ready', outputs: [] });
  await tick();
  const surface = (value) => overlay.event({ id: window.surfaceId, ...value });
  surface({ type: 'configured', width: 1280, height: 1024, output: { x: 1920, y: 0 } });
  surface({ type: 'pointer', event: 'enter', x: 200.4, y: 330 });
  surface({ type: 'pointer', event: 'down', x: 200, y: 330, button: 'left' });
  await tick();
  assert.deepEqual(screen.getCursorScreenPoint(), { x: 2120, y: 330 });
  assert.deepEqual(screen.getAllDisplays(), ['display']);
  surface({ type: 'pointer', event: 'up', x: 210, y: 340, button: 'left' });
  surface({ type: 'pointer', event: 'leave', x: 0, y: 0 });
  await tick();
  assert.deepEqual(screen.getCursorScreenPoint(), { x: -1e6, y: -1e6 }, 'away after leaving');
  assert.deepEqual(
    window.webContents.input.map(({ type, x, y, button, globalX, globalY }) => [
      type,
      x,
      y,
      button,
      globalX,
      globalY,
    ]),
    [
      ['mouseEnter', 200, 300, undefined, 2120, 330],
      ['mouseDown', 200, 300, 'left', 2120, 330],
      ['mouseUp', 210, 310, 'left', 2130, 340],
      ['mouseLeave', 0, -30, undefined, 1920, 0],
    ],
  );
});

test('hiding closes the surface, and a stopped overlay destroys its windows', async () => {
  const overlay = fakeOverlay();
  const Window = layerOverlayWindowClass(overlay.host, FakePage);
  const window = new Window({ x: 0, y: 0, width: 100, height: 100 });
  const seen = [];
  for (const name of ['show', 'hide', 'closed']) window.on(name, () => seen.push(name));
  window.showInactive();
  overlay.event({ type: 'ready', outputs: [] });
  await tick();
  window.hide();
  assert.equal(window.isVisible(), false);
  window.showInactive();
  await tick();
  overlay.child.emit('exit', 1);
  assert.equal(window.isDestroyed(), true);
  assert.equal(FakePage.last.destroyed, true);
  assert.equal(overlay.host.available, false, 'a crashed overlay is not restarted');
  assert.deepEqual(seen, ['show', 'hide', 'show', 'hide', 'closed']);
  assert.deepEqual(
    overlay.frames().map(({ header }) => header.type),
    ['open', 'close', 'open'],
  );
});

test('the drag bounds contain every point the drag hit test accepts', () => {
  const rect = { x: 100, y: 200, width: 300, height: 400 };
  const mask = {
    imageSize: { width: 100, height: 100 },
    visibleBounds: { x: 20, y: 10, width: 50, height: 80 },
  };
  const bounds = spriteDragBounds(rect, mask);
  assert.deepEqual(bounds, { x: 148, y: 228, width: 174, height: 344 });
  for (let x = rect.x - 20; x < rect.x + rect.width + 20; x += 7)
    for (let y = rect.y - 20; y < rect.y + rect.height + 20; y += 7)
      if (spriteDragHit({ x, y }, rect, mask))
        assert(
          x >= bounds.x &&
            x <= bounds.x + bounds.width &&
            y >= bounds.y &&
            y <= bounds.y + bounds.height,
        );
  assert.equal(spriteDragBounds({ ...rect, enabled: false }, mask), null);
});
