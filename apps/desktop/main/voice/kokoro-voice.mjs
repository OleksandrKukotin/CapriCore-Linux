// SPDX-License-Identifier: GPL-3.0-only
// Kokoro-82M as a native voice: espeak-ng turns text into phonemes on the main
// thread, and a worker thread runs the ONNX model on the CPU.
import { readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import upstream from '../../../../config/voice/kokoro-tts-upstream.json' with { type: 'json' };
import { installedKokoroTts } from '../../../../packages/installer/src/kokoro-tts-install.mjs';
import { espeakExecutable } from './espeak-voice.mjs';
import { pauseAfter, phonemize, splitPhonemes, tokenize } from './kokoro-phonemes.mjs';

export const KOKORO_BACKEND = 'kokoro';
export const KOKORO_MODEL = 'kokoro-82m-v1.0';
const { vocab, voice: VOICE, sampleRate: RATE, maxTokens: MAX_TOKENS } = upstream;
const STYLE = 256;
const MAX_TEXT = 1200;
const MAX_SECONDS = 45;
export const KOKORO_MISSING = 'Download the Kokoro voice in Voice models before selecting it.';
export const KOKORO_NEEDS_ESPEAK =
  'Kokoro reads text through eSpeak NG. Install it with your package manager (for example: sudo pacman -S espeak-ng).';
const KOKORO_FAILED = 'Kokoro could not synthesize this line.';

/**
 * Reads one voice's style table from voices-v1.0.bin: an uncompressed zip of
 * .npy arrays shaped (510, 1, 256), one style row per token count.
 */
export function readVoiceStyle(bytes, name) {
  const invalid = () => new Error('Invalid Kokoro voices file.');
  let offset = 0;
  while (offset + 30 <= bytes.length && bytes.readUInt32LE(offset) === 0x04034b50) {
    const method = bytes.readUInt16LE(offset + 8);
    let size = bytes.readUInt32LE(offset + 18);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const extraLength = bytes.readUInt16LE(offset + 28);
    const entry = bytes.toString('utf8', offset + 30, offset + 30 + nameLength);
    const start = offset + 30 + nameLength + extraLength;
    if (size === 0xffffffff) {
      // numpy writes zip64 entries: the real sizes are in extra field 0x0001,
      // uncompressed then compressed, eight bytes each.
      size = null;
      for (let at = offset + 30 + nameLength; at + 4 <= start; ) {
        const id = bytes.readUInt16LE(at);
        const length = bytes.readUInt16LE(at + 2);
        if (id === 0x0001 && length >= 16) size = Number(bytes.readBigUInt64LE(at + 12));
        at += 4 + length;
      }
      if (size === null) throw invalid();
    }
    if (start + size > bytes.length) throw invalid();
    if (entry === name + '.npy') {
      if (method !== 0) throw invalid();
      const npy = bytes.subarray(start, start + size);
      if (npy.toString('latin1', 0, 6) !== '\x93NUMPY') throw invalid();
      const headerLength = npy[6] === 1 ? npy.readUInt16LE(8) : npy.readUInt32LE(8);
      const headerStart = npy[6] === 1 ? 10 : 12;
      const header = npy.toString('latin1', headerStart, headerStart + headerLength);
      if (
        !header.includes("'descr': '<f4'") ||
        !header.includes("'fortran_order': False") ||
        !/'shape': \(510, 1, 256\)/.test(header)
      )
        throw invalid();
      const data = npy.subarray(headerStart + headerLength);
      if (data.length !== MAX_TOKENS * STYLE * 4) throw invalid();
      return new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length));
    }
    offset = start + size;
  }
  throw invalid();
}

/** Physical cores: ONNX Runtime is fastest with one thread per core, not per SMT thread. */
export function physicalCores(cpuRoot = '/sys/devices/system/cpu') {
  try {
    const cores = new Set();
    for (const cpu of readdirSync(cpuRoot).filter((name) => /^cpu\d+$/.test(name)))
      cores.add(readFileSync(path.join(cpuRoot, cpu, 'topology/core_cpus_list'), 'utf8').trim());
    if (cores.size) return cores.size;
  } catch {}
  return Math.max(1, Math.floor(os.availableParallelism() / 2));
}

/**
 * Trims leading and trailing silence like librosa.effects.trim(top_db=60),
 * which kokoro-onnx applies to every batch before joining them.
 */
export function trimSilence(audio, topDb = 60, frame = 2048, hop = 512) {
  if (!audio.length) return audio;
  const frames = Math.max(1, Math.ceil(audio.length / hop));
  const rms = new Float64Array(frames);
  let peak = 0;
  for (let index = 0; index < frames; index++) {
    // Centered frames, as librosa pads by half a frame on each side.
    const from = Math.max(0, index * hop - frame / 2);
    const to = Math.min(audio.length, index * hop + frame / 2);
    let sum = 0;
    for (let i = from; i < to; i++) sum += audio[i] * audio[i];
    rms[index] = Math.sqrt(sum / frame);
    peak = Math.max(peak, rms[index]);
  }
  if (!peak) return audio.subarray(0, 0);
  const floor = peak * 10 ** (-topDb / 20);
  let first = 0;
  while (first < frames && rms[first] <= floor) first++;
  let last = frames - 1;
  while (last > first && rms[last] <= floor) last--;
  return audio.subarray(first * hop, Math.min(audio.length, (last + 1) * hop));
}

function createWorker(model, threads) {
  return new Worker(new URL('./kokoro-worker.mjs', import.meta.url), {
    workerData: { model, threads },
  });
}

export class KokoroVoice {
  constructor({
    root,
    installed = () => installedKokoroTts(root),
    executable = () => espeakExecutable(),
    readVoices = (file) => readFileSync(file),
    worker = createWorker,
    threads = physicalCores(),
    phonemes = phonemize,
  } = {}) {
    Object.assign(this, { installed, executable, readVoices, worker, threads, phonemes });
    this.controller = new AbortController();
    this.pending = null;
    this.engine = null;
    this.requests = new Map();
    this.nextId = 0;
  }

  identity() {
    return `${KOKORO_MODEL}:${VOICE}`;
  }

  /** Starts the worker and loads the voice style; later calls reuse them. */
  prepare() {
    const espeak = this.executable();
    if (!espeak) return Promise.reject(new Error(KOKORO_NEEDS_ESPEAK));
    const files = this.installed();
    if (!files) return Promise.reject(new Error(KOKORO_MISSING));
    if (this.engine?.model === files.model) return this.engine.ready.then(() => this.engine);
    this.close();
    const engine = { model: files.model, espeak };
    engine.style = readVoiceStyle(this.readVoices(files.voices), VOICE);
    engine.thread = this.worker(files.model, this.threads);
    engine.ready = new Promise((resolve, reject) => {
      engine.thread.once('error', () => reject(new Error(KOKORO_FAILED)));
      engine.thread.once('exit', () => reject(new Error(KOKORO_FAILED)));
      engine.thread.once('message', (message) =>
        message?.type === 'ready' ? resolve() : reject(new Error(KOKORO_FAILED)),
      );
    });
    engine.thread.on('message', ({ id, audio, error } = {}) => {
      const request = this.requests.get(id);
      if (!request) return;
      this.requests.delete(id);
      if (error || !(audio instanceof Float32Array)) request.reject(new Error(KOKORO_FAILED));
      else request.resolve(audio);
    });
    engine.thread.on('exit', () => {
      for (const request of this.requests.values()) request.reject(new Error(KOKORO_FAILED));
      this.requests.clear();
      if (this.engine === engine) this.engine = null;
    });
    engine.ready.catch(() => {
      if (this.engine === engine) this.close();
    });
    this.engine = engine;
    return engine.ready.then(() => engine);
  }

  infer(engine, tokens) {
    const id = this.nextId++;
    const style = engine.style.slice((tokens.length - 1) * STYLE, tokens.length * STYLE);
    return new Promise((resolve, reject) => {
      this.requests.set(id, { resolve, reject });
      engine.thread.postMessage({ id, tokens, style }, [style.buffer]);
    });
  }

  async synthesize({ text, signal }) {
    const lifetime = this.controller.signal;
    const request = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
    request.throwIfAborted();
    // One line at a time: the worker shares the CPU cores between requests.
    const task = Promise.resolve(this.pending)
      .catch(() => {})
      .then(() => this.synthesizeLine(text, request));
    this.pending = task;
    try {
      return await task;
    } finally {
      if (this.pending === task) this.pending = null;
    }
  }

  async synthesizeLine(text, signal) {
    signal.throwIfAborted();
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT || text.includes('\0'))
      throw new Error('Kokoro needs a short line of text.');
    const engine = await this.prepare();
    signal.throwIfAborted();
    let phonemes;
    try {
      phonemes = await this.phonemes(text, { executable: engine.espeak, vocab, signal });
    } catch {
      signal.throwIfAborted();
      throw new Error(KOKORO_FAILED);
    }
    const batches = splitPhonemes(phonemes, MAX_TOKENS);
    if (!batches.length) throw new Error('Kokoro found nothing to say in this line.');
    const parts = [];
    let samples = 0;
    for (const [index, batch] of batches.entries()) {
      const tokens = tokenize(batch, vocab);
      if (!tokens.length) continue;
      const audio = trimSilence(await this.infer(engine, tokens));
      // A cancelled line still finishes its current batch in the worker.
      signal.throwIfAborted();
      parts.push(audio);
      samples += audio.length;
      const pause = index < batches.length - 1 ? Math.round(pauseAfter(batch) * RATE) : 0;
      if (pause) {
        parts.push(new Float32Array(pause));
        samples += pause;
      }
      if (samples > MAX_SECONDS * RATE)
        throw new Error('Kokoro produced too much audio for one line.');
    }
    if (!samples) throw new Error('Kokoro found nothing to say in this line.');
    const pcm = Buffer.allocUnsafe(samples * 4);
    let offset = 0;
    for (const part of parts)
      for (const sample of part)
        offset = pcm.writeFloatLE(Math.max(-1, Math.min(1, sample)), offset);
    return new Response(pcm, {
      headers: { 'content-type': 'application/octet-stream', 'x-sample-rate': String(RATE) },
    });
  }

  /** Drops queued work; a batch already in the worker finishes and is discarded. */
  cancel() {
    this.controller.abort();
    this.controller = new AbortController();
    return this.pending?.catch(() => {});
  }

  /** Stops the worker and frees the model's memory. */
  close() {
    const engine = this.engine;
    this.engine = null;
    if (engine) void engine.thread.terminate();
  }
}
