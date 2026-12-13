// SPDX-License-Identifier: GPL-3.0-only
/**
 * Tells the user's window resizes from Capri's own.
 *
 * On native Wayland the compositor resizes the companion window
 * (`xdg_toplevel.resize`), and Electron's Linux `resize` event fires the same
 * way for that as for Capri's own `setBounds` calls. Capri marks each size it
 * asks for; a resize to a marked size, or one that lands just after Capri
 * changed the window (the compositor or a minimum may adjust the size she
 * asked for), is hers. Any other resize is the user's, reported once the
 * size has stopped changing.
 */
export class ResizeTracker {
  constructor({
    window,
    onUserResize,
    expiryMs = 1000,
    graceMs = 150,
    settleMs = 300,
    now = () => performance.now(),
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  }) {
    Object.assign(this, { window, onUserResize, expiryMs, graceMs, settleMs, now });
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.expected = [];
    this.lastOwn = -Infinity;
    this.timer = undefined;
    this.onResize = () => this.resized();
    window.on('resize', this.onResize);
  }

  /** Capri is about to change the window's size; `size` is what she asks for, if known. */
  expect(size) {
    const at = this.now();
    this.lastOwn = at;
    this.expected = this.expected.filter((entry) => at - entry.at < this.expiryMs);
    if (size) this.expected.push({ width: size.width, height: size.height, at });
    // A user resize still settling is overridden by Capri's.
    this.cancel();
  }

  /** `window.setBounds`, marked as Capri's own. */
  setBounds(target, bounds, animate) {
    this.expect(bounds);
    if (animate === undefined) target.setBounds(bounds);
    else target.setBounds(bounds, animate);
  }

  resized() {
    if (this.window.isDestroyed()) return;
    const [width, height] = this.window.getSize();
    const at = this.now();
    this.expected = this.expected.filter((entry) => at - entry.at < this.expiryMs);
    const match = this.expected.findIndex(
      (entry) => entry.width === width && entry.height === height,
    );
    if (match >= 0) {
      // Sizes asked for before this one were passed through on the way.
      this.expected.splice(0, match + 1);
      return;
    }
    if (at - this.lastOwn < this.graceMs) return;
    this.cancel();
    this.timer = this.setTimer(() => {
      this.timer = undefined;
      if (this.window.isDestroyed()) return;
      const [finalWidth, finalHeight] = this.window.getSize();
      this.onUserResize({ width: finalWidth, height: finalHeight });
    }, this.settleMs);
  }

  cancel() {
    if (this.timer === undefined) return;
    this.clearTimer(this.timer);
    this.timer = undefined;
  }

  dispose() {
    this.cancel();
    if (!this.window.isDestroyed()) this.window.off('resize', this.onResize);
  }
}
