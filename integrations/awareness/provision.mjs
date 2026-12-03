// SPDX-License-Identifier: GPL-3.0-only
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { layerOverlayBinary } from '../../apps/desktop/main/app/layer-overlay.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));

/**
 * App awareness runs `capri-overlay awareness` (apps/overlay), which reads the
 * window list, idle state and logind session events. Build it once with
 * `npm run overlay:build`; there is nothing else to install.
 */
export function ensureAwareness({ binary = layerOverlayBinary(root) } = {}) {
  if (!binary)
    throw Object.assign(new Error('App awareness needs the overlay. Run: npm run overlay:build'), {
      code: 'CAPRI_OVERLAY_MISSING',
    });
  return binary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(`App awareness is ready: ${ensureAwareness()}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
