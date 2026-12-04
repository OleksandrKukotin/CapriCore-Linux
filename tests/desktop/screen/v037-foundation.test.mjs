// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { shadeBounds } from '../../../apps/desktop/renderer/effects/dimming-settings.mjs';
import { publishLaunchReceipt } from '../../../packages/runtime/src/host/launch-receipt.mjs';
import { observationOptions } from '../../../apps/desktop/main/screen/screen-observation.mjs';
import {
  validateLanguages,
  LANGUAGE_DEFAULTS,
  resolveLanguages,
} from '../../../apps/desktop/renderer/shared/language-settings.mjs';
const parent = path.resolve('.runtime/v037-unit');
mkdirSync(parent, { recursive: true });
test('compact shade follows visible controls, removes unused portrait area and clamps to the window', () => {
  const viewport = { width: 480, height: 660 },
    rect = { x: 40, y: 410, width: 420, height: 240 };
  assert.deepEqual(shadeBounds([rect], viewport, true), { x: 28, y: 398, width: 444, height: 262 });
  assert.deepEqual(shadeBounds([], viewport, true), { x: 0, y: 0, width: 0, height: 0 });
  assert.deepEqual(shadeBounds([rect], viewport, false), { x: 0, y: 0, ...viewport });
});
test('custom screen leases are bounded and fast multilingual recognition is a separate opt-in mode', () => {
  assert.deepEqual(observationOptions({ intervalMs: 47000, durationMs: 930000 }), {
    intervalMs: 47000,
    durationMs: 930000,
  });
  for (const value of [{ intervalMs: 14999 }, { durationMs: 7200001 }, { intervalMs: NaN }])
    assert.throws(() => observationOptions(value));
  const language = validateLanguages({ ...LANGUAGE_DEFAULTS, recognition: 'auto-europe' });
  assert.equal(resolveLanguages(language).recognition, 'auto-europe');
  assert.equal(language.autoDetect, false);
});
test('launch acknowledgements require a nonce and cannot follow a linked private folder', () => {
  const root = mkdtempSync(path.join(parent, 'launch-'));
  assert.equal(publishLaunchReceipt(root, '../../invalid'), false);
  assert.equal(publishLaunchReceipt(root, 'a'.repeat(32)), true);
  const receipt = JSON.parse(
    readFileSync(path.join(root, 'data/run/launch-' + 'a'.repeat(32) + '.json')),
  );
  assert.equal(receipt.phase, 'window-ready');
  const linked = mkdtempSync(path.join(parent, 'linked-'));
  symlinkSync(
    path.join(root, 'data'),
    path.join(linked, 'data'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  assert.throws(() => publishLaunchReceipt(linked, 'b'.repeat(32)), /Linked/);
});
