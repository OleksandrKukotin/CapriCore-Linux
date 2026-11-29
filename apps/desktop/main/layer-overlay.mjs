// SPDX-License-Identifier: GPL-3.0-only
/**
 * Capri's out-of-frame avatar on native Wayland.
 *
 * A Wayland client cannot place its windows, keep them above others or read
 * the global pointer, so the Electron overlay windows of AvatarDetach cannot
 * work there. Instead each overlay page renders offscreen, and its changed
 * regions stream to `capri-overlay embed` (apps/overlay), which shows them on
 * a wlr-layer-shell surface covering the output. Only the rectangles Capri
 * reports as interactive catch the pointer; the compositor sends pointer
 * events over them, and they return to the page as ordinary mouse input.
 *
 * KDE Plasma and wlroots compositors (labwc, sway, Hyprland) support
 * layer-shell. GNOME does not, and keeps roaming off.
 */
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { accessSync, constants } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const maxHeader = 64 * 1024;
const frameRate = 30;
const keys = ['x', 'y', 'width', 'height'];
const finiteRect = (rect) => rect && keys.every((key) => Number.isFinite(rect[key]));

/** The built overlay, or null. Build it with `npm run overlay:build`. */
export function layerOverlayBinary(root, { access = accessSync } = {}) {
  const file = path.join(root, 'apps/overlay/target/release/capri-overlay');
  try {
    access(file, constants.X_OK);
    return file;
  } catch {
    return null;
  }
}

/** One frame of the embed protocol: u32 LE header length, JSON header, payload. */
export function encodeFrame(header, payload) {
  const json = Buffer.from(JSON.stringify(payload ? { ...header, bytes: payload.length } : header));
  if (json.length > maxHeader) throw new Error('Overlay message is too large');
  const length = Buffer.alloc(4);
  length.writeUInt32LE(json.length);
  return payload ? [length, json, payload] : [length, json];
}

/** Whole-pixel rectangles clipped to `size`, without empty ones. */
export function inputRects(rects, size) {
  const result = [];
  for (const rect of rects) {
    if (!finiteRect(rect)) continue;
    const x = Math.max(0, Math.floor(rect.x)),
      y = Math.max(0, Math.floor(rect.y));
    const right = Math.min(size.width, Math.ceil(rect.x + rect.width));
    const bottom = Math.min(size.height, Math.ceil(rect.y + rect.height));
    if (right > x && bottom > y) result.push({ x, y, width: right - x, height: bottom - y });
  }
  return result;
}

/** The running `capri-overlay embed` process, shared by every overlay window. */
export class LayerOverlayHost extends EventEmitter {
  constructor({ binary, spawnImpl = spawn, env = process.env } = {}) {
    super();
    Object.assign(this, { binary, spawnImpl, env });
    this.outputs = [];
    this.cursor = null;
    this.nextId = 1;
  }

  get available() {
    return Boolean(this.binary) && !this.failed;
  }

  start() {
    if (this.child) return this.ready;
    if (!this.available) return Promise.reject(new Error('The Wayland overlay is unavailable'));
    const child = this.spawnImpl(this.binary, ['embed'], {
      env: this.env,
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    this.child = child;
    this.ready = new Promise((resolve, reject) => {
      this.once('ready', resolve);
      this.once('stopped', () => reject(new Error('The Wayland overlay stopped')));
    });
    this.ready.catch(() => {});
    child.stdin.on('error', () => {});
    child.on('error', () => this.stopped());
    child.on('exit', () => this.stopped());
    createInterface({ input: child.stdout }).on('line', (line) => {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      this.event(event);
    });
    return this.ready;
  }

  event(event) {
    if (event.type === 'ready' || event.type === 'outputs') {
      this.outputs = Array.isArray(event.outputs) ? event.outputs : [];
      if (event.type === 'ready') this.emit('ready');
      return;
    }
    if (event.type === 'error') {
      console.warn('Capri overlay:', String(event.message).slice(0, 200));
      return;
    }
    if (Number.isInteger(event.id)) this.emit(`surface:${event.id}`, event);
  }

  stopped() {
    if (this.child === null) return;
    this.child = null;
    this.cursor = null;
    // A crashed overlay is not restarted in a loop; Capri falls back to her frame.
    this.failed = true;
    this.emit('stopped');
  }

  send(header, payload) {
    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed) return false;
    for (const part of encodeFrame(header, payload)) stdin.write(part);
    return true;
  }

  stop() {
    this.send({ type: 'quit' });
    this.child?.stdin.end();
  }
}

/**
 * A BrowserWindow stand-in for AvatarDetach: an offscreen page shown on a
 * layer surface. It implements the window calls AvatarDetach makes.
 */
export function layerOverlayWindowClass(host, ElectronBrowserWindow) {
  return class LayerOverlayWindow extends EventEmitter {
    constructor(options = {}) {
      super();
      const { x = 0, y = 0, width = 1, height = 1 } = options;
      this.area = { x, y, width, height };
      this.surfaceId = host.nextId++;
      this.visible = false;
      this.destroyed = false;
      this.offset = { x: 0, y: 0 };
      this.size = null;
      this.page = new ElectronBrowserWindow({
        ...options,
        show: false,
        webPreferences: { ...options.webPreferences, offscreen: true },
      });
      this.webContents = this.page.webContents;
      this.id = this.page.id;
      this.webContents.setFrameRate(frameRate);
      this.webContents.on('paint', (_event, dirty, image) => this.paint(dirty, image));
      this.onSurface = (event) => this.surfaceEvent(event);
      host.on(`surface:${this.surfaceId}`, this.onSurface);
      this.onStopped = () => this.destroy();
      host.on('stopped', this.onStopped);
      this.page.once('closed', () => this.destroy());
    }

    isDestroyed() {
      return this.destroyed;
    }

    isVisible() {
      return this.visible && !this.destroyed;
    }

    loadURL(...args) {
      return this.page.loadURL(...args);
    }

    showInactive() {
      if (this.destroyed || this.visible) return;
      this.visible = true;
      this.open();
      this.emit('show');
    }

    show() {
      this.showInactive();
    }

    hide() {
      if (this.destroyed || !this.visible) return;
      this.visible = false;
      this.size = null;
      if (host.cursor?.surfaceId === this.surfaceId) host.cursor = null;
      host.send({ type: 'close', id: this.surfaceId });
      this.emit('hide');
    }

    destroy() {
      if (this.destroyed) return;
      this.hide();
      this.destroyed = true;
      host.off(`surface:${this.surfaceId}`, this.onSurface);
      host.off('stopped', this.onStopped);
      if (!this.page.isDestroyed()) this.page.destroy();
      this.emit('closed');
    }

    getBounds() {
      return { ...this.area };
    }

    setBounds(bounds) {
      if (!finiteRect(bounds)) return;
      const moved = bounds.x !== this.area.x || bounds.y !== this.area.y;
      this.area = { ...bounds };
      this.page.setContentSize(Math.max(1, bounds.width), Math.max(1, bounds.height));
      if (this.visible && moved) this.open();
    }

    // The input region replaces Electron's click-through switch.
    setIgnoreMouseEvents() {}
    setAlwaysOnTop() {}
    moveTop() {}
    setMenu() {}
    getNativeWindowHandle() {
      return Buffer.alloc(0);
    }

    /** Rectangles in page coordinates that should catch the pointer. */
    setInputRegion(rects) {
      if (!this.size) return;
      const shifted = rects.map(
        (rect) =>
          finiteRect(rect) && { ...rect, x: rect.x + this.offset.x, y: rect.y + this.offset.y },
      );
      const region = inputRects(shifted, this.size);
      const key = JSON.stringify(region);
      if (key === this.inputKey) return;
      this.inputKey = key;
      host.send({ type: 'input', id: this.surfaceId, rects: region });
    }

    open() {
      this.size = null;
      this.inputKey = null;
      void host
        .start()
        .then(() => {
          if (this.visible && !this.destroyed)
            host.send({
              type: 'open',
              id: this.surfaceId,
              output: Object.fromEntries(keys.map((key) => [key, Math.round(this.area[key])])),
            });
        })
        .catch(() => this.destroy());
    }

    surfaceEvent(event) {
      if (this.destroyed) return;
      if (event.type === 'configured') {
        // The surface covers the output; the page may cover only its work area.
        this.size = { width: event.width, height: event.height };
        this.offset = { x: this.area.x - event.output.x, y: this.area.y - event.output.y };
        this.inputKey = null;
        this.emit('configured');
        this.webContents.invalidate();
      } else if (event.type === 'closed') {
        this.destroy();
      } else if (event.type === 'pointer') {
        this.pointer(event);
      }
    }

    pointer({ event, x, y, button }) {
      const local = { x: Math.round(x - this.offset.x), y: Math.round(y - this.offset.y) };
      const global = { globalX: this.area.x + local.x, globalY: this.area.y + local.y };
      if (event === 'leave') {
        if (host.cursor?.surfaceId === this.surfaceId) host.cursor = null;
        this.webContents.sendInputEvent({ type: 'mouseLeave', ...local, ...global });
        return;
      }
      host.cursor = { x: global.globalX, y: global.globalY, surfaceId: this.surfaceId };
      if (event === 'enter') {
        this.webContents.sendInputEvent({ type: 'mouseEnter', ...local, ...global });
        return;
      }
      if (event === 'motion') {
        this.webContents.sendInputEvent({ type: 'mouseMove', ...local, ...global });
        return;
      }
      if (!button) return;
      this.webContents.sendInputEvent({
        type: event === 'down' ? 'mouseDown' : 'mouseUp',
        button,
        clickCount: 1,
        ...local,
        ...global,
      });
    }

    paint(dirty, image) {
      if (!this.visible || !this.size || this.destroyed || !finiteRect(dirty)) return;
      // The overlay reads unsigned coordinates; clip to the surface first.
      const x = dirty.x + this.offset.x,
        y = dirty.y + this.offset.y;
      const left = Math.max(0, -x),
        top = Math.max(0, -y);
      const crop = {
        x: dirty.x + left,
        y: dirty.y + top,
        width: Math.min(dirty.width - left, this.size.width - Math.max(0, x)),
        height: Math.min(dirty.height - top, this.size.height - Math.max(0, y)),
      };
      if (crop.width < 1 || crop.height < 1) return;
      const patch = image.crop(crop);
      const { width, height } = patch.getSize();
      const pixels = patch.toBitmap();
      if (!width || !height || pixels.length !== width * height * 4) return;
      host.send(
        { type: 'patch', id: this.surfaceId, x: x + left, y: y + top, width, height },
        pixels,
      );
    }
  };
}

/** Electron's screen, with the pointer as the overlay last saw it. */
export function layerOverlayScreen(screen, host) {
  const away = { x: -1e6, y: -1e6 };
  return new Proxy(screen, {
    get(target, property) {
      if (property === 'getCursorScreenPoint')
        return () => (host.cursor ? { x: host.cursor.x, y: host.cursor.y } : { ...away });
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
