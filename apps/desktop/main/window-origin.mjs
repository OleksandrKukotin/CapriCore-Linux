// SPDX-License-Identifier: GPL-3.0-only
/**
 * Where the companion window really is on native Wayland.
 *
 * Wayland never tells a client where its window was placed, so Electron
 * reports a made-up origin. Capri learns the real one when a pointer position
 * is known both on the desktop (from the layer-shell overlay) and inside the
 * window (from the page): the window's content starts at the difference. The
 * user can move the window afterwards, so every new sighting replaces it.
 */
export class WindowOrigin {
  constructor() {
    this.content = null;
  }

  /** The pointer was at `desktop` on screen and at `local` inside the window's content. */
  learn(desktop, local) {
    if (![desktop?.x, desktop?.y, local?.x, local?.y].every(Number.isFinite)) return;
    this.content = { x: Math.round(desktop.x - local.x), y: Math.round(desktop.y - local.y) };
  }

  /** `window`, with its position calls corrected once the origin is known. */
  wrap(window) {
    return new Proxy(window, {
      get: (target, property) => {
        if (property === 'getContentBounds') return () => this.contentBounds(target);
        if (property === 'getBounds') return () => this.bounds(target);
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  contentBounds(window) {
    const bounds = window.getContentBounds();
    return this.content ? { ...bounds, ...this.content } : bounds;
  }

  bounds(window) {
    const bounds = window.getBounds();
    if (!this.content) return bounds;
    // The frame keeps its reported offset from the content.
    const content = window.getContentBounds();
    return {
      ...bounds,
      x: this.content.x - (content.x - bounds.x),
      y: this.content.y - (content.y - bounds.y),
    };
  }
}

/**
 * Wait briefly for the page to report a pointer position seen at or after
 * `since`. Right after a drag over the window ends, the compositor gives the
 * pointer to the window, and the page sees it there.
 */
export async function pointerInWindow(read, since, { attempts = 3, delayMs = 60 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    let value;
    try {
      value = await read();
    } catch {
      return null;
    }
    if (value && Number.isFinite(value.x) && Number.isFinite(value.y) && value.at >= since)
      return { x: value.x, y: value.y };
  }
  return null;
}
