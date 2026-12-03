import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import catalog from '../../../config/voice/tts-catalog.json' with { type: 'json' };
import languages from '../../../apps/shared/languages.json' with { type: 'json' };
import {
  ESPEAK_BACKEND,
  ESPEAK_MISSING,
  ESPEAK_MODEL,
  ESPEAK_VARIANT,
  EspeakVoice,
  espeakDialect,
  espeakExecutable,
  espeakPcm,
  runEspeak,
} from '../../../apps/desktop/main/voice/espeak-voice.mjs';
import {
  voiceRuntimeKind,
  voiceRuntimes,
} from '../../../apps/desktop/main/voice/voice-catalog-service.mjs';

const VOICES = `Pty Language       Age/Gender VoiceName          File                 Other Languages
 5  cmn             --/M      Chinese_(Mandarin) sit/cmn              (zh-cmn 5)(zh 5)
 5  de              --/M      German             gmw/de
 2  en-gb           --/M      English_(Great_Britain) gmw/en               (en 2)
 2  en-us           --/M      English_(America)  gmw/en-US            (en 3)
 5  fr-fr           --/M      French_(France)    roa/fr               (fr 5)
 5  nb              --/M      Norwegian_Bokmål   gmq/nb               (no 5)
 5  pt              --/M      Portuguese_(Portugal) roa/pt               (pt-pt 5)
 5  pt-br           --/M      Portuguese_(Brazil) roa/pt-BR            (pt 6)
`;

/** eSpeak's piped WAV: placeholder RIFF/data lengths, 22.05 kHz mono s16. */
function pipedWav(samples, rate = 22050) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(0x7ffff024, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(0x7ffff000, 40);
  const body = Buffer.alloc(samples.length * 2);
  samples.forEach((value, index) => body.writeInt16LE(value, index * 2));
  return Buffer.concat([header, body]);
}

test('eSpeak dialects map Capri languages to installed voices', () => {
  assert.equal(espeakDialect(VOICES, 'en'), 'en-us');
  assert.equal(espeakDialect(VOICES, 'fr'), 'fr-fr');
  assert.equal(espeakDialect(VOICES, 'no'), 'nb');
  assert.equal(espeakDialect(VOICES, 'zh'), 'cmn');
  assert.equal(espeakDialect(VOICES, 'pt-BR'), 'pt-br');
  assert.equal(espeakDialect(VOICES, 'pt'), 'pt');
  assert.equal(espeakDialect(VOICES, 'de'), 'de');
  assert.equal(espeakDialect(VOICES, 'sw'), null);
  assert.equal(espeakDialect(VOICES.replace(/.*en-us.*\n/, ''), 'en'), 'en-gb');
  // An explicit fallback beats any regional voice of the first choice.
  const brazilAndPortugal = VOICES.replace(/^ 5  pt  .*\n/m, '').replace(
    ' 5  pt-br ',
    ' 5  pt-pt           --/M      Portuguese_(Portugal) roa/pt-PT\n 5  pt-br ',
  );
  assert.equal(espeakDialect(brazilAndPortugal, 'pt'), 'pt-pt');
  assert.equal(espeakDialect(brazilAndPortugal, 'pt-BR'), 'pt-br');
});

test('eSpeak audio decodes despite placeholder lengths and resamples to 24 kHz', () => {
  const pcm = espeakPcm(pipedWav(Array.from({ length: 22050 }, () => 16384)));
  assert.equal(pcm.length / 4, 24000);
  assert.equal(pcm.readFloatLE(0), 0.5);
  assert.equal(pcm.readFloatLE(pcm.length - 4), 0.5);
  assert.throws(() => espeakPcm(Buffer.from('RIFF')), /invalid audio/);
  assert.throws(() => espeakPcm(pipedWav([1, 2, 3], 4000)), /invalid audio/);
  const stereo = pipedWav([1, 2]);
  stereo.writeUInt16LE(2, 22);
  assert.throws(() => espeakPcm(stereo), /invalid audio/);
  assert.throws(() => espeakPcm(pipedWav(new Array(46 * 22050).fill(0))), /invalid audio/);
});

test('espeak-ng is found only as an executable file on absolute PATH entries', (t) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'capri-espeak-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const plain = path.join(folder, 'plain');
  const runnable = path.join(folder, 'runnable');
  mkdirSync(plain);
  mkdirSync(runnable);
  writeFileSync(path.join(plain, 'espeak-ng'), '', { mode: 0o644 });
  writeFileSync(path.join(runnable, 'espeak-ng'), '', { mode: 0o755 });
  assert.equal(espeakExecutable(['relative', plain].join(path.delimiter)), null);
  assert.equal(
    espeakExecutable([plain, runnable].join(path.delimiter)),
    path.join(runnable, 'espeak-ng'),
  );
});

test('the adapter speaks through stdin with the Capri variant and caches the dialect', async () => {
  const calls = [];
  const voice = new EspeakVoice({
    executable: () => '/usr/bin/espeak-ng',
    command: async (file, args, options) => {
      calls.push({ file, args, input: options.input });
      return args[0] === '--voices' ? Buffer.from(VOICES) : pipedWav([0, 16384]);
    },
  });
  const adapter = voice.forLanguage('en');
  assert.equal(adapter.backend, ESPEAK_BACKEND);
  assert.equal(adapter.identity(), `${ESPEAK_MODEL}:${ESPEAK_VARIANT}:en`);
  await adapter.prepare();
  const response = await adapter.synthesize({ text: 'Hello, choom.' });
  await adapter.synthesize({ text: 'Again.' });
  assert.equal(response.headers.get('x-sample-rate'), '24000');
  assert.equal(calls.filter(({ args }) => args[0] === '--voices').length, 1);
  const speak = calls.find(({ args }) => args.includes('--stdin'));
  assert.deepEqual(speak.args, ['--stdin', '--stdout', '-b', '1', '-v', `en-us+${ESPEAK_VARIANT}`]);
  assert.equal(speak.input, 'Hello, choom.');
  assert.ok(!speak.args.some((arg) => arg.includes('choom')));
});

test('runEspeak writes the line to the child process stdin, not argv', async (t) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'capri-espeak-stdin-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // Stands in for espeak-ng: echoes stdin and its argument count to stdout.
  const executable = path.join(folder, 'espeak-ng');
  writeFileSync(executable, '#!/bin/sh\nprintf "%s|" "$#"\nexec cat\n', { mode: 0o755 });
  const output = await runEspeak(executable, ['--stdin', '--stdout'], {
    input: 'Hello, chóom.',
    signal: AbortSignal.timeout(5000),
    timeout: 5000,
    maxBuffer: 1024,
  });
  assert.equal(output.toString('utf8'), '2|Hello, chóom.');
});

test('the adapter reports a missing install, unknown languages and bad input', async () => {
  const missing = new EspeakVoice({ executable: () => null });
  await assert.rejects(missing.forLanguage('en').prepare(), { message: ESPEAK_MISSING });
  const voice = new EspeakVoice({
    executable: () => '/usr/bin/espeak-ng',
    command: async () => Buffer.from(VOICES),
  });
  await assert.rejects(voice.prepare('sw'), /no voice for this language/);
  for (const text of ['', '   ', 'a\0b', 'x'.repeat(1201), 42])
    await assert.rejects(voice.synthesize('en', text), /short line/);
});

test('process failures stay generic and cancel aborts pending synthesis', async () => {
  const failing = new EspeakVoice({
    executable: () => '/usr/bin/espeak-ng',
    command: async (file, args) => {
      if (args[0] === '--voices') return Buffer.from(VOICES);
      throw new Error(`Command failed: espeak-ng ${args.join(' ')} secret line`);
    },
  });
  await assert.rejects(failing.synthesize('en', 'secret line'), (error) => {
    assert.doesNotMatch(error.message, /secret/);
    return true;
  });
  let started;
  const waiting = new Promise((resolve) => (started = resolve));
  const hanging = new EspeakVoice({
    executable: () => '/usr/bin/espeak-ng',
    command: (file, args, { signal }) =>
      args[0] === '--voices'
        ? Promise.resolve(Buffer.from(VOICES))
        : new Promise((_, reject) => {
            started();
            signal.addEventListener('abort', () => reject(signal.reason));
          }),
  });
  const line = hanging.synthesize('en', 'Wait for it.');
  await waiting;
  await hanging.cancel();
  await assert.rejects(line, { name: 'AbortError' });
});

test('the catalog offers eSpeak for every speech language without a Python runtime', () => {
  const model = catalog.models.find(({ id }) => id === ESPEAK_MODEL);
  assert.equal(model.backend, ESPEAK_BACKEND);
  assert.deepEqual(model.devices, ['cpu']);
  assert.deepEqual(
    model.languages,
    languages.filter(({ speech }) => speech).map(({ id }) => id),
  );
  assert.equal(voiceRuntimeKind(model), ESPEAK_BACKEND);
  assert.deepEqual(voiceRuntimes('/nonexistent', model), []);
});

test('real eSpeak NG synthesizes English 24 kHz audio', { skip: !espeakExecutable() }, async () => {
  const voice = new EspeakVoice();
  const response = await voice.forLanguage('en').synthesize({ text: 'Battery at eighty percent.' });
  const pcm = Buffer.from(await response.arrayBuffer());
  assert.ok(pcm.length / 4 > 24000 * 0.5, 'expected at least half a second of speech');
  let peak = 0;
  for (let i = 0; i < pcm.length; i += 4) peak = Math.max(peak, Math.abs(pcm.readFloatLE(i)));
  assert.ok(peak > 0.05 && peak <= 1);
});
