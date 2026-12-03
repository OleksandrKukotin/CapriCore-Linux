// SPDX-License-Identifier: GPL-3.0-only
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findExecutable } from '../../../../packages/runtime/src/host/paths.mjs';
import { platformUnavailable } from '../../../../packages/runtime/src/host/platform.mjs';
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

/** KDE Plasma lacks wlr-screencopy; KWin lets Spectacle take screenshots instead. */
export function kdeSession(env = process.env) {
  return /(^|:)KDE(:|$)/i.test(env.XDG_CURRENT_DESKTOP ?? '');
}

/**
 * The pixel rectangle of `region` within a workspace image, and the output size
 * grim would produce for it: logical size, scaled down to fit `limit`.
 */
export function workspaceCrop(region, workspace, image, limit) {
  const area = region ?? workspace;
  const ratio = image.width / workspace.width;
  const left = Math.max(0, Math.round((area.x - workspace.x) * ratio));
  const top = Math.max(0, Math.round((area.y - workspace.y) * ratio));
  const crop = {
    x: left,
    y: top,
    width: Math.min(image.width - left, Math.round(area.width * ratio)),
    height: Math.min(image.height - top, Math.round(area.height * ratio)),
  };
  if (crop.width < 1 || crop.height < 1) throw new Error('The region is outside the screen');
  const scale = grimScale(area, limit);
  return {
    crop,
    width: Math.max(1, Math.round(area.width * scale)),
    height: Math.max(1, Math.round(area.height * scale)),
  };
}

/**
 * Screen frames for observation and clips. The Windows worker used GDI/PrintWindow.
 * On Linux, wlroots compositors (sway, labwc, Hyprland, river) share their screens
 * through wlr-screencopy, which `grim` reads. Regions use the compositor's logical
 * layout coordinates, the same ones Electron reports as display bounds. KDE Plasma
 * captures the whole workspace through Spectacle, which `image` crops and scales;
 * `workspace` returns the logical bounds of all monitors. Other desktops need the
 * ScreenCast portal; see docs/windows-heritage.md.
 */
export class ScreenFrameWorker {
  constructor({
    spawnImpl = spawn,
    env = process.env,
    grim,
    spectacle,
    display,
    image,
    workspace,
  } = {}) {
    Object.assign(this, { spawnImpl, env, image, workspace });
    this.grim = grim === undefined ? findExecutable('grim', { env }) : grim;
    this.spectacle =
      spectacle === undefined ? kdeSession(env) && findExecutable('spectacle', { env }) : spectacle;
    this.display = display === undefined ? waylandDisplay(env) : display;
    this.queue = Promise.resolve();
    this.pending = 0;
    this.children = new Set();
  }

  get available() {
    if (this.spectacle) return Boolean(this.image && this.workspace);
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
    return this.spectacle
      ? this.spectacleFrame(region, limit, signal)
      : this.grimFrame(region, limit, signal);
  }

  async grimFrame(region, limit, signal) {
    const args = ['-t', 'png', '-l', '1', '-s', String(grimScale(region, limit))];
    if (region) args.push('-g', `${region.x},${region.y} ${region.width}x${region.height}`);
    args.push('-');
    const env = { ...this.env, WAYLAND_DISPLAY: this.display };
    const png = await this.capture(this.grim, args, env, signal);
    const { width, height } = screenshotDimensions(png);
    if (width > limit.width || height > limit.height)
      throw new Error('Screen frame exceeds limits');
    return { png, width, height, ...(region && { bounds: { ...region } }) };
  }

  async spectacleFrame(region, limit, signal) {
    const folder = mkdtempSync(path.join(tmpdir(), 'capri-frame-'));
    const file = path.join(folder, 'frame.png');
    try {
      // Background, no notification, whole workspace.
      await this.capture(this.spectacle, ['-b', '-n', '-f', '-o', file], this.env, signal);
      signal?.throwIfAborted();
      const full = readFileSync(file);
      if (full.length > maxBytes) throw new Error('Screen frame exceeds limits');
      const { crop, width, height } = workspaceCrop(
        region,
        this.workspace(),
        screenshotDimensions(full),
        limit,
      );
      const png = this.image({ png: full, crop, width, height });
      return { png, width, height, ...(region && { bounds: { ...region } }) };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  /** Runs a capture tool and resolves with its standard output. */
  capture(file, args, env, signal) {
    return new Promise((resolve, reject) => {
      const child = this.spawnImpl(file, args, { env, stdio: ['ignore', 'pipe', 'ignore'] });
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
        finish(null, Buffer.concat(chunks));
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
