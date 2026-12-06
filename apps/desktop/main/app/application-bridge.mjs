// SPDX-License-Identifier: GPL-3.0-only
import { spawn } from 'node:child_process';
import path from 'node:path';
import { platformUnavailable } from '../../../../packages/runtime/src/host/platform.mjs';

/**
 * The fixed application bridge (input, accessibility, app launch) was a Windows
 * helper. Linux needs AT-SPI2 plus the RemoteDesktop portal; until then every
 * bridge call reports a platform error. The command policy below is kept.
 */
export function applicationBridgeExecutable() {
  throw platformUnavailable('Desktop application actions');
}

/** One short-lived owned helper per call, with private stdio and bounded runtime. */
export function callApplicationBridge(root, command, { signal, stillAllowed = () => true } = {}) {
  signal?.throwIfAborted();
  if (!stillAllowed()) throw new Error('Application permission is disabled');
  const executable = applicationBridgeExecutable(root);
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { PATH: '/usr/bin:/bin', TMPDIR: path.join(root, '.runtime/tmp') },
    });
    let output = '',
      errorOutput = '',
      settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearInterval(permissionCheck);
      signal?.removeEventListener('abort', abort);
      if (error) {
        // Input cleanup must run after the owned helper has actually stopped.
        // Rejecting immediately after kill() can race a final injected key-down.
        let terminationTimer;
        const terminated = () => {
          clearTimeout(terminationTimer);
          reject(error);
        };
        child.once('close', terminated);
        terminationTimer = setTimeout(terminated, 2000);
        terminationTimer.unref?.();
        child.kill();
        if (child.exitCode !== null || child.signalCode !== null) terminated();
      } else resolve(value);
    };
    const abort = () => finish(signal.reason ?? new Error('Application action cancelled'));
    const timeout = setTimeout(
      () =>
        finish(
          new Error(
            'The application did not respond in time; its current state must be checked before retrying.',
          ),
        ),
      12000,
    );
    const permissionCheck = setInterval(() => {
      try {
        if (!stillAllowed())
          finish(new Error('Application permission was revoked during the action'));
      } catch (error) {
        finish(error);
      }
    }, 100);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.length > 65536) finish(new Error('Application response exceeds limit'));
    });
    child.stderr.on('data', (chunk) => {
      errorOutput += chunk.toString('utf8');
      if (errorOutput.length > 8192) {
        finish(new Error('Application diagnostic exceeds limit'));
      }
    });
    child.on('error', (error) => finish(error));
    child.on('close', () => {
      try {
        const result = JSON.parse(output);
        if (typeof result.ok !== 'boolean') throw new Error('Invalid application response');
        if (!result.ok) {
          const error = new Error(result.error ?? 'The application action failed');
          if (/^COMPUTER_[A-Z_]+$/.test(result.errorCode ?? '')) error.code = result.errorCode;
          if (result.inputPerformed === false) error.inputPerformed = false;
          throw error;
        }
        finish(null, result);
      } catch (error) {
        finish(error);
      }
    });
    child.stdin.on('error', (error) => finish(error));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    if (!stillAllowed()) {
      finish(new Error('Application permission is disabled'));
      return;
    }
    const request = JSON.stringify(command) + '\n';
    child.stdin.end(request);
  });
}

/**
 * The desktop-control helper (app launch, accessible inspection, input) was a
 * Windows program. The Linux backend will use AT-SPI2 for the accessibility
 * tree and the RemoteDesktop portal (libei) for input; see docs/windows-heritage.md.
 */
export function ensureDesktopActions() {
  throw platformUnavailable('Desktop application actions');
}
