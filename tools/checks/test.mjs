// SPDX-License-Identifier: GPL-3.0-only
import { availableParallelism, tmpdir } from 'node:os';
import { mkdtempDisposableSync, readdirSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { root, nodePath } from '../../packages/runtime/src/index.mjs';
// Artwork qualification is deliberately separate from device/model-free unit tests.
const optional = new Set([
  'tests/desktop/avatar/desktop-avatar.test.mjs',
  'tests/desktop/avatar/desktop-animation.test.mjs',
]);
const files = readdirSync(path.join(root, 'tests'), { recursive: true })
  .map((name) => 'tests/' + name.split(path.sep).join('/'))
  .filter((file) => file.endsWith('.test.mjs') && !optional.has(file))
  .sort();
using scratch = mkdtempDisposableSync(path.join(realpathSync.native(tmpdir()), 'capri-test-run-'));
const env = { ...process.env, TEMP: scratch.path, TMP: scratch.path, TMPDIR: scratch.path };
const result = spawnSync(
  nodePath,
  [
    '--test',
    '--test-concurrency=' + Math.min(4, availableParallelism()),
    ...files,
    ...process.argv.slice(2),
  ],
  { cwd: root, env, stdio: 'inherit', windowsHide: true },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
