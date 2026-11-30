// SPDX-License-Identifier: GPL-3.0-only
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createInterface } from 'node:readline';
import { AWARENESS_SOURCE, validateObservation } from './initiative-policy.mjs';

/** Wayland app_ids Capri's own windows can carry; they never count as the foreground app. */
export const CAPRI_APP_IDS = Object.freeze(['capri', 'capri verification', 'electron']);
const maxLine = 32768;

/**
 * App awareness: foreground app, browser tab changes, idle, lock, suspend and
 * shutdown, as metadata only (never images or titles). The events come from
 * `capri-overlay awareness` (apps/overlay/src/awareness.rs): KDE's or wlroots'
 * window list, ext-idle-notify and logind. Events: 'status', 'observation',
 * 'browser-tab-changed', 'failure'.
 */
export class AwarenessObserver extends EventEmitter {
  constructor({ binary = null, spawnImpl = spawn, env = process.env } = {}) {
    super();
    Object.assign(this, { binary, spawnImpl, env });
    this.status = 'off';
    this.generation = 0;
    this.lastFailure = null;
    this.sources = null;
  }
  snapshot() {
    return {
      status: this.status,
      active: this.status === 'active',
      capturesImages: false,
      capturesTitles: false,
      lastFailure: this.lastFailure,
      sources: this.sources,
    };
  }
  publish(status) {
    this.status = status;
    this.emit('status', this.snapshot());
  }
  start({ ignoredProcessIds = [process.pid], ignoredAppIds = CAPRI_APP_IDS } = {}) {
    if (this.child) return this.starting;
    if (!this.binary) throw new Error('App awareness needs the overlay: npm run overlay:build');
    if (
      !Array.isArray(ignoredProcessIds) ||
      ignoredProcessIds.length > 10 ||
      !ignoredProcessIds.every((n) => Number.isInteger(n) && n > 0) ||
      !Array.isArray(ignoredAppIds) ||
      ignoredAppIds.length > 10 ||
      !ignoredAppIds.every((id) => typeof id === 'string' && id.length <= 80)
    )
      throw new Error('Invalid observer startup');
    const generation = ++this.generation;
    this.publish('starting');
    const child = this.spawnImpl(this.binary, ['awareness'], {
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    this.starting = new Promise((resolve, reject) => {
      let ready = false;
      this.rejectStartup = reject;
      const timer = setTimeout(() => failure(new Error('App awareness startup timed out')), 15000);
      this.startTimer = timer;
      const failure = (error) => {
        clearTimeout(timer);
        if (generation !== this.generation) return;
        this.lastFailure = {
          at: new Date().toISOString(),
          phase: ready ? 'running' : 'startup',
          code: String(error.code ?? error.name).slice(0, 60),
          message: String(error.message).slice(0, 400),
        };
        this.stop();
        this.publish('failed');
        if (!ready) reject(error);
        this.emit('failure', 'App awareness stopped. Basic conversation is still available.');
      };
      const line = (text) => {
        if (generation !== this.generation) return;
        if (text.length > maxLine) throw new Error('Observer response exceeds limit');
        const event = JSON.parse(text);
        if (
          !ready &&
          event.type === 'ready' &&
          event.source === AWARENESS_SOURCE &&
          event.capturesImages === false &&
          event.capturesTitles === false
        ) {
          this.sources = {
            foreground: ['plasma', 'wlr'].includes(event.foreground) ? event.foreground : null,
            idle: event.idle === true,
            session: event.session === true,
          };
          if (!this.sources.foreground && !this.sources.idle && !this.sources.session)
            throw new Error('No desktop event source is available');
          clearTimeout(timer);
          this.rejectStartup = null;
          ready = true;
          this.lastFailure = null;
          this.publish('active');
          resolve(this.snapshot());
        } else if (
          ready &&
          event.kind === 'browser.tab-changed' &&
          event.schemaVersion === 1 &&
          event.source === AWARENESS_SOURCE
        )
          this.emit('browser-tab-changed', {
            windowId: event.windowId,
            processName: event.processName?.toLowerCase(),
          });
        else if (ready) this.emit('observation', validateObservation(event));
        else throw new Error('Observer was not ready');
      };
      createInterface({ input: child.stdout }).on('line', (text) => {
        try {
          line(text);
        } catch (error) {
          failure(error);
        }
      });
      child.stderr.on('data', () => {});
      child.on('error', failure);
      child.on('close', () => {
        if (generation === this.generation) failure(new Error('App awareness closed'));
      });
      child.stdin.on('error', failure);
      child.stdin.write(JSON.stringify({ ignoredProcessIds, ignoredAppIds }) + '\n');
    });
    return this.starting;
  }
  stop() {
    this.generation++;
    clearTimeout(this.startTimer);
    const reject = this.rejectStartup;
    this.rejectStartup = null;
    const error = new Error('App awareness startup cancelled');
    error.name = 'AbortError';
    reject?.(error);
    const child = this.child;
    this.child = null;
    this.starting = null;
    if (child) {
      // Closing stdin ends the helper; kill it if it lingers.
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 600);
      timer.unref();
    }
    if (this.status !== 'off') this.publish('off');
  }
}
