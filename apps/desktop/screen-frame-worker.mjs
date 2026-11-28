// SPDX-License-Identifier: GPL-3.0-only
import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { findExecutable } from '../../packages/runtime/src/host/paths.mjs';
import { platformUnavailable } from '../../packages/runtime/src/host/platform.mjs';
import { screenshotDimensions } from './screenshot-files.mjs';

const rectKeys = ['x', 'y', 'width', 'height'];
const validEdge = (n) => Number.isInteger(n) && n > 0 && n <= 16384;
const maxBytes = 96 * 1024 * 1024;
const timeoutMs = 10000;

/**
 * The compositor socket for grim. Capri may run under XWayland (window placement
 * needs it), where WAYLAND_DISPLAY is unset, so fall back to the session's socket.
 */
export function waylandDisplay(env = process.env, { list = readdirSync, stat = statSync } = {}) {
  if (env.WAYLAND_DISPLAY) return env.WAYLAND_DISPLAY;
  const folder = env.XDG_RUNTIME_DIR;
  if (!folder) return null;
  try {
    return (
      list(folder)
        .filter((name) => /^wayland-\d+$/.test(name))
        .sort()
        .find((name) => stat(path.join(folder, name)).isSocket()) ?? null
    );
  } catch {
    return null;
  }
}

/** grim's scale factor so the image fits `limit`; never upscales past logical size. */
export function grimScale(region, limit) {
  if (!region) return 1;
  const scale = Math.min(1, limit.width / region.width, limit.height / region.height);
  return Math.floor(scale * 10000) / 10000;
}

/**
 * Screen frames for observation and clips. The Windows worker used GDI/PrintWindow.
 * On Linux, wlroots compositors (sway, labwc, Hyprland, river) share their screens
 * through wlr-screencopy, which `grim` reads. Regions use the compositor's logical
 * layout coordinates, the same ones Electron reports as display bounds. Other
 * desktops need the ScreenCast portal; see docs/linux/windows-heritage.md.
 */
export class ScreenFrameWorker {
  constructor({ spawnImpl = spawn, env = process.env, grim, display } = {}) {
    Object.assign(this, { spawnImpl, env });
    this.grim = grim === undefined ? findExecutable('grim', { env }) : grim;
    this.display = display === undefined ? waylandDisplay(env) : display;
    this.queue = Promise.resolve();
    this.pending = 0;
    this.children = new Set();
  }

  get available() {
    return Boolean(this.grim && this.display);
  }

  frame({ region, ownedWindow, limit = { width: 16384, height: 16384 }, signal } = {}) {
    signal?.throwIfAborted();
    if (this.disposed) throw new Error('Screen capture closed');
    // Wayland gives clients no way to read another window's pixels by handle.
    if (ownedWindow !== undefined) throw platformUnavailable('Window capture');
    if (
      (region &&
        (!rectKeys.every((key) => Number.isSafeInteger(region[key])) ||
          !validEdge(region.width) ||
          !validEdge(region.height))) ||
      !validEdge(limit.width) ||
      !validEdge(limit.height)
    )
      throw new Error('Invalid screen frame request');
    if (!this.available) throw platformUnavailable('Screen capture');
    if (this.pending >= 8) throw new Error('Screen capture is busy');
    this.pending++;
    const result = this.queue.then(() => {
      signal?.throwIfAborted();
      if (this.disposed) throw new Error('Screen capture closed');
      return this.run(region, limit, signal);
    });
    this.queue = result
      .catch(() => {})
      .finally(() => {
        this.pending--;
      });
    return result;
  }

  run(region, limit, signal) {
    const args = ['-t', 'png', '-l', '1', '-s', String(grimScale(region, limit))];
    if (region) args.push('-g', `${region.x},${region.y} ${region.width}x${region.height}`);
    args.push('-');
    const env = { ...this.env, WAYLAND_DISPLAY: this.display };
    return new Promise((resolve, reject) => {
      const child = this.spawnImpl(this.grim, args, { env, stdio: ['ignore', 'pipe', 'ignore'] });
      this.children.add(child);
      const chunks = [];
      let size = 0,
        done = false;
      const finish = (error, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        this.children.delete(child);
        if (error) {
          child.kill();
          reject(error);
        } else resolve(value);
      };
      const abort = () => finish(signal.reason ?? new Error('Screen capture cancelled'));
      const timer = setTimeout(() => finish(new Error('Screen capture timed out')), timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      child.on('error', () => finish(new Error('Screen capture could not start')));
      child.stdout.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) finish(new Error('Screen frame exceeds limits'));
        else chunks.push(chunk);
      });
      child.on('close', (code) => {
        if (code !== 0) return finish(new Error('The compositor refused screen capture'));
        try {
          const png = Buffer.concat(chunks);
          const { width, height } = screenshotDimensions(png);
          if (width > limit.width || height > limit.height)
            throw new Error('Screen frame exceeds limits');
          finish(null, { png, width, height, ...(region && { bounds: { ...region } }) });
        } catch (error) {
          finish(error);
        }
      });
    });
  }

  close() {
    for (const child of this.children) child.kill();
    this.children.clear();
  }

  dispose() {
    this.disposed = true;
    this.close();
  }
}
