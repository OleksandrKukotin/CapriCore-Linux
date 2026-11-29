// SPDX-License-Identifier: GPL-3.0-only
// System voice through eSpeak NG: a formant synthesizer that runs on the CPU
// with no model download. Installed with the distribution's package manager.
import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

export const ESPEAK_BACKEND = 'espeak-ng';
export const ESPEAK_MODEL = 'espeak-ng-system';
// eSpeak's base voices are male; a female variant suits Capri.
export const ESPEAK_VARIANT = 'f5';
export const ESPEAK_MISSING =
  'Install eSpeak NG with your package manager (for example: sudo pacman -S espeak-ng) to use the system voice.';
const ESPEAK_NO_LANGUAGE = 'eSpeak NG has no voice for this language.';
const ESPEAK_FAILED = 'eSpeak NG could not synthesize this line.';

// Capri language ids whose eSpeak voice is not named after the id itself.
const DIALECTS = {
  en: ['en-us', 'en-gb', 'en'],
  fr: ['fr-fr', 'fr'],
  no: ['nb', 'no'],
  zh: ['cmn', 'zh'],
  'pt-BR': ['pt-br'],
  pt: ['pt', 'pt-pt'],
};
const OUTPUT_RATE = 24000;
const MAX_SECONDS = 45;
const MAX_TEXT = 1200;
const run = promisify(execFile);

/** Absolute path of an executable espeak-ng on PATH, or null. */
export function espeakExecutable(searchPath = process.env.PATH) {
  for (const directory of (searchPath ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(directory)) continue;
    const executable = path.join(directory, 'espeak-ng');
    try {
      if (!statSync(executable).isFile()) continue;
      accessSync(executable, constants.X_OK);
      return executable;
    } catch {}
  }
  return null;
}

/** Picks the eSpeak voice for a Capri language from `espeak-ng --voices` output. */
export function espeakDialect(voicesOutput, language) {
  const available = new Set(
    voicesOutput
      .split(/\r?\n/)
      .map((line) => /^\s*\d+\s+([a-z0-9-]+)\s/i.exec(line)?.[1].toLowerCase())
      .filter(Boolean),
  );
  const codes = DIALECTS[language] ?? [language.toLowerCase()];
  // Every exact name first: Portuguese must not settle for pt-br just because
  // pt-br sorts before the explicit pt-pt fallback.
  const exact = codes.find((code) => available.has(code));
  if (exact) return exact;
  for (const code of codes) {
    const regional = [...available].find((candidate) => candidate.startsWith(code + '-'));
    if (regional) return regional;
  }
  return null;
}

/**
 * Converts eSpeak's mono 16-bit WAV to 24 kHz float32 PCM. When writing to a
 * pipe eSpeak leaves placeholder RIFF and data lengths, so the header is read
 * at fixed offsets and the data runs to the end of the buffer.
 */
export function espeakPcm(wav) {
  const invalid = () => new Error('eSpeak NG returned invalid audio.');
  if (
    wav.length <= 44 ||
    wav.toString('ascii', 0, 4) !== 'RIFF' ||
    wav.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
    wav.readUInt32LE(16) !== 16 ||
    wav.readUInt16LE(20) !== 1 ||
    wav.readUInt16LE(22) !== 1 ||
    wav.readUInt16LE(34) !== 16 ||
    wav.toString('ascii', 36, 40) !== 'data' ||
    wav.length % 2
  )
    throw invalid();
  const rate = wav.readUInt32LE(24);
  if (rate < 8000 || rate > 48000) throw invalid();
  const count = (wav.length - 44) / 2;
  const samples = Math.ceil((count * OUTPUT_RATE) / rate);
  if (samples > MAX_SECONDS * OUTPUT_RATE) throw invalid();
  // Linear interpolation is transparent for a formant synth's narrow band.
  const pcm = Buffer.allocUnsafe(samples * 4);
  for (let i = 0; i < samples; i++) {
    const position = (i * rate) / OUTPUT_RATE;
    const left = Math.floor(position);
    const a = wav.readInt16LE(44 + left * 2);
    const b = wav.readInt16LE(44 + Math.min(count - 1, left + 1) * 2);
    pcm.writeFloatLE((a + (b - a) * (position - left)) / 32768, i * 4);
  }
  return pcm;
}

export async function runEspeak(executable, args, { input, signal, timeout, maxBuffer }) {
  const command = run(executable, args, {
    encoding: 'buffer',
    signal,
    timeout,
    maxBuffer,
    env: { LANG: 'C.UTF-8' },
  });
  command.child.stdin.on('error', () => {});
  // Text goes through stdin so spoken lines never appear in the process list.
  command.child.stdin.end(input ?? '', 'utf8');
  return (await command).stdout;
}

export class EspeakVoice {
  constructor({ executable = () => espeakExecutable(), command = runEspeak } = {}) {
    this.executable = executable;
    this.command = command;
    this.controller = new AbortController();
    this.pending = new Set();
    this.dialects = new Map();
  }

  async exec(executable, args, { input, signal } = {}) {
    const lifetime = this.controller.signal;
    signal = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
    signal.throwIfAborted();
    const task = this.command(executable, args, {
      input,
      signal,
      timeout: input ? 15000 : 5000,
      maxBuffer: input ? 48000 * 2 * MAX_SECONDS + 44 : 256 * 1024,
    });
    this.pending.add(task);
    try {
      return await task;
    } catch {
      signal.throwIfAborted();
      // Process errors can echo argv; keep the message generic.
      throw new Error(ESPEAK_FAILED);
    } finally {
      this.pending.delete(task);
    }
  }

  /** Resolves (and caches) the eSpeak voice for a language. */
  async prepare(language, { signal } = {}) {
    signal?.throwIfAborted();
    const executable = this.executable();
    if (!executable) throw new Error(ESPEAK_MISSING);
    const cached = this.dialects.get(language);
    if (cached?.executable === executable) return cached;
    const output = await this.exec(executable, ['--voices'], { signal });
    const dialect = espeakDialect(output.toString('utf8'), language);
    if (!dialect) throw new Error(ESPEAK_NO_LANGUAGE);
    const voice = { executable, dialect };
    this.dialects.set(language, voice);
    return voice;
  }

  /** Native-voice adapter consumed by VoiceService and the wake acknowledgement cache. */
  forLanguage(language) {
    return {
      backend: ESPEAK_BACKEND,
      identity: () => `${ESPEAK_MODEL}:${ESPEAK_VARIANT}:${language}`,
      prepare: (options) => this.prepare(language, options),
      synthesize: ({ text, signal }) => this.synthesize(language, text, signal),
      cancel: () => this.cancel(),
    };
  }

  async synthesize(language, text, signal) {
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT || text.includes('\0'))
      throw new Error('eSpeak NG needs a short line of text.');
    signal = signal ? AbortSignal.any([signal, this.controller.signal]) : this.controller.signal;
    const { executable, dialect } = await this.prepare(language, { signal });
    const wav = await this.exec(
      executable,
      ['--stdin', '--stdout', '-b', '1', '-v', `${dialect}+${ESPEAK_VARIANT}`],
      { input: text, signal },
    );
    return new Response(espeakPcm(wav), {
      headers: {
        'content-type': 'application/octet-stream',
        'x-sample-rate': String(OUTPUT_RATE),
      },
    });
  }

  async cancel() {
    this.controller.abort();
    this.controller = new AbortController();
    await Promise.allSettled(this.pending);
  }
}
