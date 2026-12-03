// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { WindowOrigin, pointerInWindow } from '../../../apps/desktop/main/app/window-origin.mjs';

const window = {
  getContentBounds: () => ({ x: 0, y: 30, width: 400, height: 300 }),
  getBounds: () => ({ x: 0, y: 0, width: 400, height: 330 }),
  isVisible: () => true,
  title: 'Capri',
};

test('the window keeps its reported position until a pointer sighting corrects it', () => {
  const origin = new WindowOrigin();
  const placed = origin.wrap(window);
  assert.deepEqual(placed.getContentBounds(), { x: 0, y: 30, width: 400, height: 300 });
  origin.learn({ x: 520.4, y: 700 }, { x: 20, y: 100 });
  assert.deepEqual(placed.getContentBounds(), { x: 500, y: 600, width: 400, height: 300 });
  assert.deepEqual(placed.getBounds(), { x: 500, y: 570, width: 400, height: 330 });
  assert.equal(placed.isVisible(), true);
  assert.equal(placed.title, 'Capri');
  origin.learn({ x: NaN, y: 0 }, { x: 0, y: 0 });
  assert.deepEqual(placed.getContentBounds().x, 500, 'an invalid sighting changes nothing');
});

test('only a pointer the page saw after the drop counts', async () => {
  const fast = { attempts: 2, delayMs: 1 };
  assert.deepEqual(await pointerInWindow(async () => ({ x: 5, y: 6, at: 100 }), 100, fast), {
    x: 5,
    y: 6,
  });
  assert.equal(await pointerInWindow(async () => ({ x: 5, y: 6, at: 99 }), 100, fast), null);
  assert.equal(await pointerInWindow(async () => null, 100, fast), null);
  const failing = async () => {
    throw new Error('renderer gone');
  };
  assert.equal(await pointerInWindow(failing, 100, fast), null);
  let calls = 0;
  const late = async () => (++calls === 2 ? { x: 1, y: 2, at: 200 } : null);
  assert.deepEqual(await pointerInWindow(late, 100, fast), { x: 1, y: 2 });
});
