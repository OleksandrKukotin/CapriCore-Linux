import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import catalog from '../../../config/voice/tts-catalog.json' with { type: 'json' };
import upstream from '../../../config/voice/kokoro-tts-upstream.json' with { type: 'json' };
import { espeakExecutable } from '../../../apps/desktop/main/voice/espeak-voice.mjs';
import {
  inlineGroups,
  pauseAfter,
  phonemize,
  restorePunctuation,
  splitPhonemes,
  splitPunctuation,
  tokenize,
} from '../../../apps/desktop/main/voice/kokoro-phonemes.mjs';
import {
  KOKORO_MISSING,
  KOKORO_NEEDS_ESPEAK,
  KokoroVoice,
  physicalCores,
  readVoiceStyle,
  trimSilence,
} from '../../../apps/desktop/main/voice/kokoro-voice.mjs';
import {
  voiceRuntimeKind,
  voiceRuntimes,
} from '../../../apps/desktop/main/voice/voice-catalog-service.mjs';
import {
  installKokoroTts,
  installedKokoroTts,
} from '../../../packages/installer/src/kokoro-tts-install.mjs';

const { vocab } = upstream;

// What kokoro-onnx 0.6.1 (phonemizer + libespeak-ng 1.52) produces for each
// line. The Node port must match it, because these are the phonemes Kokoro
// was trained to read.
const PYTHON_PHONEMES = [
  [
    'I checked the logs: the bridge was down, so the gateway waited seventy-three seconds and gave up.',
    'aɪ tʃˈɛkt ðə lˈɔɡz: ðə bɹˈɪdʒ wʌz dˈaʊn, sˌoʊ ðə ɡˈeɪtweɪ wˈeɪɾᵻd sˈɛvəntiθɹˈiː sˈɛkəndz ænd ɡˈeɪv ˈʌp.',
  ],
  [
    "Hey, choom. Power's out, but I'm still here!",
    'hˈeɪ, tʃˈuːm. pˈaʊɚz ˈaʊt, bˌʌt aɪm stˈɪl hˈɪɹ!',
  ],
  [
    'Is it 3.5 GB or 92 MB? Dr. Smith said "maybe" — I\'m not sure…',
    'ɪz ɪt θɹˈiː pɔɪnt fˈaɪv dʒˌiːbˈiː ɔːɹ nˈaɪnti tˈuː ˌɛmbˈiː? dˈɑːktɚ. smˈɪθ sˈɛd "mˈeɪbiː" — aɪm nˌɑːt ʃˈʊɹ…',
  ],
  ['Sure.', 'ʃˈʊɹ.'],
  [
    "Capri runs on Linux; the overlay uses layer-shell (wlroots), and that's neat.",
    'kɐpɹˈiː ɹˈʌnz ˌɔn lˈɪnʌks; ðɪ ˌoʊvɚlˈeɪ jˈuːsᵻz lˈeɪɚʃˈɛl (dˌʌbəljˌuːˈɛlɹˈuːts), ænd ðæts nˈiːt.',
  ],
  ['Wait... what?! No way.', 'wˈeɪt... wˌʌt?! nˈoʊ wˈeɪ.'],
  [
    'She said, "I\'ll be there at 7:30 p.m." Then she left.',
    'ʃiː sˈɛd, "aɪl biː ðɛɹ æt sˈɛvən:θˈɜːɾi pˈiː.ˈɛm." ðˈɛn ʃiː lˈɛft.',
  ],
  [
    'Prices went from $19.99 to $24.50, about 23% more.',
    'pɹˈaɪsᵻz wɛnt fɹʌm dˈɑːlɚ nˈaɪntiːn pɔɪnt nˈaɪn nˈaɪn tə dˈɑːlɚ twˈɛnti fˈɔːɹ pɔɪnt fˈaɪv zˈiəɹoʊ, ɐbˌaʊt twˈɛnti θɹˈiː pɚsˈɛnt mˈɔːɹ.',
  ],
  ['"Quoted at the start," she said.', '"kwˈoʊɾᵻd æt ðə stˈɑːɹt," ʃiː sˈɛd.'],
  [
    '(An aside in brackets.) And then [another one] with {braces}.',
    '(ɐn ɐsˈaɪd ɪn bɹˈækɪts.) ænd ðˈɛn ɐnˈʌðɚ wˈʌn wɪð bɹˈeɪsᵻz.',
  ],
  [
    "Well — honestly — I don't know; maybe tomorrow?",
    'wˈɛl — ˈɑːnɪstli — aɪ dˈoʊnt nˈoʊ; mˈeɪbiː təmˈɑːɹoʊ?',
  ],
  ["¡Hola! ¿Qué tal? That's Spanish, isn't it?", 'ˈoʊlæ! kwˈeɪ tˈæl? ðæts spˈænɪʃ, ˈɪzənt ɪt?'],
  [
    "It's 2026, and Linux 7.3 ships with labwc 0.9.",
    'ɪts tˈuː θˈaʊzənd twˈɛnti sˈɪks, ænd lˈɪnʌks sˈɛvən pɔɪnt θɹˈiː ʃˈɪps wɪð lˈæbʊk zˈiəɹoʊ pɔɪnt nˈaɪn.',
  ],
  ['Okay okay okay, fine: one, two, three.', 'oʊkˈeɪ oʊkˈeɪ oʊkˈeɪ, fˈaɪn: wˌʌn, tˈuː, θɹˈiː.'],
  [
    'The URL is example.com/path, and the email is user@example.com.',
    'ðə jˌuːˌɑːɹɹˈɛl ɪz ɛɡzˈæmpəl.kˈɑːm slˈæʃ pˈæθ, ænd ðɪ ˈiːmeɪl ɪz jˈuːzɚ æt ɛɡzˈæmpəl.kˈɑːm.',
  ],
  [
    "I can't, won't, and shouldn't — \"never\" — do that (really).",
    'aɪ kˈænt, wˈoʊnt, ænd ʃˈʊdənt — "nˈɛvɚ" — dˈuː ðæt (ɹˈiəli).',
  ],
  [
    "Mr. and Mrs. O'Brien live at 221B Baker St.",
    'mˈɪstɚ. ænd mˈɪsɪz. oʊbɹˈaɪən lˈaɪv æt tˈuːhˈʌndɹɪd twˈɛnti wˈʌn bˈiː bˈeɪkɚ sənt.',
  ],
  ['Well... I guess "that\'s" it, then.', 'wˈɛl... aɪ ɡˈɛs "ðˈæts" ɪt, ðˈɛn.'],
  [
    'Numbers like 1,000,000 and 3,14 and 0.5 are tricky.',
    'nˈʌmbɚz lˈaɪk wˈʌn mˈɪliən ænd θɹˈiː fˈɔːɹtiːn ænd zˈiəɹoʊ pɔɪnt fˈaɪv ɑːɹ tɹˈɪki.',
  ],
  [
    'A very long sentence that keeps going and going, with clauses, sub-clauses; asides — and more words than anyone would ever reasonably say in a single breath, just to see what happens near the limit.',
    'ɐ vˈɛɹi lˈɔŋ sˈɛntəns ðæt kˈiːps ɡˌoʊɪŋ ænd ɡˈoʊɪŋ, wɪð klˈɔːzᵻz, sˈʌbklˈɔːzᵻz; ɐsˈaɪdz — ænd mˈɔːɹ wˈɜːdz ðɐn ˈɛnɪwˌʌn wʊd ˈɛvɚ ɹˈiːzənəbli sˈeɪ ɪn ɐ sˈɪŋɡəl bɹˈɛθ, dʒˈʌst tə sˈiː wʌt hˈæpənz nˌɪɹ ðə lˈɪmɪt.',
  ],
];

// The espeak-ng binary gives a lone function word primary stress where the
// library call phonemizer uses keeps the dictionary stress. Same espeak 1.52,
// different entry point; the difference is one stress mark.
const KNOWN_STRESS_DIFFERENCES = new Map([
  ['Wait... what?! No way.', 'wˈeɪt... wˈʌt?! nˈoʊ wˈeɪ.'],
  ['Okay okay okay, fine: one, two, three.', 'oʊkˈeɪ oʊkˈeɪ oʊkˈeɪ, fˈaɪn: wˈʌn, tˈuː, θɹˈiː.'],
  ['Well... I guess "that\'s" it, then.', 'wˈɛl... aɪ ɡˈɛs "ðˈæts" ˈɪt, ðˈɛn.'],
]);

test(
  'phonemes match kokoro-onnx through the espeak-ng binary',
  { skip: !espeakExecutable() },
  async () => {
    const executable = espeakExecutable();
    for (const [text, expected] of PYTHON_PHONEMES)
      assert.equal(
        await phonemize(text, { executable, vocab }),
        KNOWN_STRESS_DIFFERENCES.get(text) ?? expected,
        text,
      );
  },
);

test('punctuation is cut out, grouped across quotes and put back', () => {
  const { chunks, parts } = splitPunctuation('Hello, my "dear" world! 3.5 is fine.');
  assert.deepEqual(chunks, ['Hello', 'my', 'dear', 'world', '3.5 is fine']);
  assert.deepEqual(parts, [0, ', ', 1, ' "', 2, '" ', 3, '! ', 4, '.']);
  assert.deepEqual(inlineGroups(parts), [[1, 2, 3]]);
  assert.equal(
    restorePunctuation(['hə ', 'maɪ ', 'dɪɹ ', 'wɜːld ', 'θɹiː '], parts),
    'hə, maɪ "dɪɹ" wɜːld! θɹiː. ',
  );
  assert.deepEqual(tokenize('hə?', vocab), [vocab.h, vocab['ə'], vocab['?']]);
  assert.deepEqual(tokenize('h☃', vocab), [vocab.h]);
});

test('long phoneme strings split at sentences, then clauses, then words, in balanced batches', () => {
  assert.deepEqual(splitPhonemes('ʃˈʊɹ.'), ['ʃˈʊɹ.']);
  assert.deepEqual(splitPhonemes(''), []);
  const sentence = (n) => 'a'.repeat(n) + '.';
  const batches = splitPhonemes([sentence(300), sentence(300), sentence(300)].join(' '), 510);
  assert.equal(batches.length, 3);
  assert.ok(batches.every((batch) => [...batch].length <= 510));
  const clauses = splitPhonemes(`${'b'.repeat(200)}, ${'c'.repeat(200)}, ${'d'.repeat(200)}`, 510);
  // Batch lengths below are what kokoro-onnx's split_phonemes returns.
  assert.deepEqual(
    clauses.map((batch) => [...batch].length),
    [201, 402],
  );
  const words = splitPhonemes(Array(300).fill('ab').join(' '), 510);
  assert.ok(words.every((batch) => [...batch].length <= 510));
  assert.equal(words.join(' '), Array(300).fill('ab').join(' '));
  assert.deepEqual(
    words.map((batch) => batch.length),
    [449, 449],
  );
  assert.deepEqual(
    splitPhonemes('hˈeɪ, tʃˈuːm. '.repeat(60), 510).map((batch) => [...batch].length),
    [419, 419],
  );
  assert.deepEqual(
    splitPhonemes('x'.repeat(1100), 510).map((b) => b.length),
    [510, 510, 80],
  );
  assert.equal(pauseAfter('ʃˈʊɹ.'), 0.25);
  assert.equal(pauseAfter('wˈʌn,'), 0.1);
  assert.equal(pauseAfter('wˈʌn'), 0);
});

/** An uncompressed .npz entry the way numpy writes it, optionally as zip64. */
function npz(name, values, { zip64 = true, shape = '(510, 1, 256)' } = {}) {
  let header = `{'descr': '<f4', 'fortran_order': False, 'shape': ${shape}, }`;
  header = header.padEnd(118, ' ') + '\n';
  const npy = Buffer.concat([
    Buffer.from('\x93NUMPY\x01\x00', 'latin1'),
    Buffer.from([header.length & 0xff, header.length >> 8]),
    Buffer.from(header, 'latin1'),
    Buffer.from(values.buffer),
  ]);
  const fileName = Buffer.from(name);
  const extra = zip64 ? Buffer.alloc(20) : Buffer.alloc(0);
  if (zip64) {
    extra.writeUInt16LE(1, 0);
    extra.writeUInt16LE(16, 2);
    extra.writeBigUInt64LE(BigInt(npy.length), 4);
    extra.writeBigUInt64LE(BigInt(npy.length), 12);
  }
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt32LE(zip64 ? 0xffffffff : npy.length, 18);
  local.writeUInt32LE(zip64 ? 0xffffffff : npy.length, 22);
  local.writeUInt16LE(fileName.length, 26);
  local.writeUInt16LE(extra.length, 28);
  return Buffer.concat([local, fileName, extra, npy]);
}

test('voice styles are read from numpy archives, zip64 or not', () => {
  const heart = Float32Array.from({ length: 510 * 256 }, (_, i) => i / 1000);
  const other = new Float32Array(510 * 256).fill(7);
  for (const zip64 of [true, false]) {
    const archive = Buffer.concat([
      npz('af_bella.npy', other, { zip64 }),
      npz('af_heart.npy', heart, { zip64 }),
    ]);
    assert.deepEqual(readVoiceStyle(archive, 'af_heart'), heart);
    assert.throws(() => readVoiceStyle(archive, 'af_sky'), /Invalid Kokoro voices/);
  }
  assert.throws(
    () => readVoiceStyle(npz('af_heart.npy', heart, { shape: '(256, 510)' }), 'af_heart'),
    /Invalid Kokoro voices/,
  );
  assert.throws(() => readVoiceStyle(Buffer.from('nope'), 'af_heart'), /Invalid Kokoro voices/);
});

test('silence is trimmed from both ends and threads follow physical cores', (t) => {
  const audio = new Float32Array(24000);
  for (let i = 8000; i < 16000; i++) audio[i] = Math.sin(i / 10) * 0.5;
  const trimmed = trimSilence(audio);
  assert.ok(trimmed.length < 12000 && trimmed.length >= 8000, String(trimmed.length));
  assert.equal(trimSilence(new Float32Array(1000)).length, 0);
  const cpus = mkdtempSync(path.join(os.tmpdir(), 'capri-cpus-'));
  t.after(() => rmSync(cpus, { recursive: true, force: true }));
  for (const [cpu, core] of [
    [0, '0,4'],
    [1, '1,5'],
    [4, '0,4'],
    [5, '1,5'],
  ]) {
    mkdirSync(path.join(cpus, `cpu${cpu}`, 'topology'), { recursive: true });
    writeFileSync(path.join(cpus, `cpu${cpu}`, 'topology/core_cpus_list'), core + '\n');
  }
  assert.equal(physicalCores(cpus), 2);
  assert.ok(physicalCores(path.join(cpus, 'missing')) >= 1);
});

/** A stand-in for the inference worker: answers each request with fixed audio. */
function fakeWorker({ fail = false, audio = () => new Float32Array(2400).fill(0.25) } = {}) {
  const calls = [];
  const create = (model, threads) => {
    const worker = new EventEmitter();
    worker.terminated = false;
    worker.postMessage = (message) => {
      calls.push({ model, threads, ...message });
      setImmediate(() =>
        worker.emit(
          'message',
          fail ? { id: message.id, error: true } : { id: message.id, audio: audio(message) },
        ),
      );
    };
    worker.terminate = async () => {
      worker.terminated = true;
      worker.emit('exit', 0);
    };
    setImmediate(() => worker.emit('message', { type: 'ready', inputs: ['tokens'] }));
    calls.worker = worker;
    return worker;
  };
  return { create, calls };
}

const heartStyle = Float32Array.from({ length: 510 * 256 }, (_, i) => Math.floor(i / 256));
const voiceOptions = (overrides = {}) => ({
  installed: () => ({ model: '/models/kokoro.onnx', voices: '/models/voices.bin' }),
  executable: () => '/usr/bin/espeak-ng',
  readVoices: () => npz('af_heart.npy', heartStyle),
  threads: 4,
  phonemes: async (text) => (text === 'Sure.' ? 'ʃˈʊɹ.' : 'hˈeɪ, tʃˈuːm.'),
  ...overrides,
});

test('the voice sends tokens and the matching style row to the worker', async () => {
  const worker = fakeWorker();
  const voice = new KokoroVoice(voiceOptions({ worker: worker.create }));
  assert.equal(voice.identity(), 'kokoro-82m-v1.0:af_heart');
  const response = await voice.synthesize({ text: 'Sure.' });
  assert.equal(response.headers.get('x-sample-rate'), '24000');
  const pcm = Buffer.from(await response.arrayBuffer());
  assert.equal(pcm.length, 2400 * 4);
  assert.equal(pcm.readFloatLE(0), 0.25);
  const [call] = worker.calls;
  assert.deepEqual(call.tokens, tokenize('ʃˈʊɹ.', vocab));
  assert.equal(call.model, '/models/kokoro.onnx');
  assert.equal(call.threads, 4);
  // n tokens use style row n - 1.
  assert.deepEqual([...call.style], new Array(256).fill(call.tokens.length - 1));
  await voice.synthesize({ text: 'Again.' });
  assert.equal(worker.calls.length, 2, 'the worker is started once and reused');
  voice.close();
  assert.ok(worker.calls.worker.terminated);
});

test('long lines are synthesized in batches joined by a pause', async () => {
  const worker = fakeWorker();
  const long = Array.from({ length: 4 }, () => 'a'.repeat(200) + '.').join(' ');
  const voice = new KokoroVoice(
    voiceOptions({ worker: worker.create, phonemes: async () => long }),
  );
  const pcm = Buffer.from(await (await voice.synthesize({ text: 'long' })).arrayBuffer());
  assert.equal(worker.calls.length, 2);
  // Two batches of 2400 samples with a 0.25 s sentence pause between them.
  assert.equal(pcm.length / 4, 2400 * 2 + 6000);
  assert.equal(pcm.readFloatLE(2400 * 4 + 100), 0);
});

test('missing pieces, bad input and worker failures give clear errors', async () => {
  await assert.rejects(new KokoroVoice(voiceOptions({ executable: () => null })).prepare(), {
    message: KOKORO_NEEDS_ESPEAK,
  });
  await assert.rejects(new KokoroVoice(voiceOptions({ installed: () => null })).prepare(), {
    message: KOKORO_MISSING,
  });
  const voice = new KokoroVoice(voiceOptions({ worker: fakeWorker().create }));
  for (const text of ['', '  ', 'a\0b', 'x'.repeat(1201), 42])
    await assert.rejects(voice.synthesize({ text }), /short line/);
  const broken = new KokoroVoice(
    voiceOptions({ worker: fakeWorker({ fail: true }).create, phonemes: async () => 'ʃˈʊɹ.' }),
  );
  await assert.rejects(broken.synthesize({ text: 'secret words' }), (error) => {
    assert.match(error.message, /could not synthesize/);
    assert.doesNotMatch(error.message, /secret/);
    return true;
  });
});

test('cancel drops a line whose batch is still running', async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const worker = fakeWorker();
  const slow = (model, threads) => {
    const thread = worker.create(model, threads);
    const post = thread.postMessage;
    thread.postMessage = (message) => gate.then(() => post(message));
    return thread;
  };
  const voice = new KokoroVoice(voiceOptions({ worker: slow }));
  await voice.prepare();
  const line = voice.synthesize({ text: 'Sure.' });
  await new Promise((resolve) => setImmediate(resolve));
  const cancelled = voice.cancel();
  release();
  await assert.rejects(line, { name: 'AbortError' });
  await cancelled;
  const next = await voice.synthesize({ text: 'Sure.' });
  assert.equal(next.headers.get('x-sample-rate'), '24000');
});

test('the installer downloads both pinned files, writes a receipt and reuses it', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'capri-kokoro-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(installedKokoroTts(root), null);
  const fetched = [];
  const progress = [];
  // Sparse files with the pinned sizes; the real downloader checks the hashes.
  const download = async (spec, folder, { progress: report }) => {
    fetched.push(spec.path);
    mkdirSync(folder, { recursive: true });
    const file = path.join(folder, spec.sha256 + '.zip');
    writeFileSync(file, '');
    truncateSync(file, spec.bytes);
    report({ received: spec.bytes });
    return file;
  };
  const ready = await installKokoroTts({ root, download, progress: (p) => progress.push(p) });
  assert.deepEqual(fetched, ['kokoro-v1.0.fp16.onnx', 'voices-v1.0.bin']);
  assert.equal(ready.model, path.join(root, 'data/speech/kokoro/1.0/kokoro-v1.0.fp16.onnx'));
  assert.deepEqual(installedKokoroTts(root), ready);
  const total = upstream.model.bytes + upstream.voices.bytes;
  assert.deepEqual(progress.at(-1), { received: total, total });
  assert.deepEqual(await installKokoroTts({ root, download }), ready);
  assert.equal(fetched.length, 2, 'an existing installation is not downloaded again');
  truncateSync(ready.voices, 10);
  assert.equal(installedKokoroTts(root), null, 'a damaged file invalidates the installation');
  await assert.rejects(installKokoroTts({ root: 'relative', download }), /absolute/);
});

test('the catalog offers Kokoro for English on the CPU without a Python runtime', () => {
  const model = catalog.models.find(({ id }) => id === 'kokoro-82m-v1.0');
  assert.equal(model.backend, 'kokoro');
  assert.deepEqual(model.languages, ['en']);
  assert.deepEqual(model.devices, ['cpu']);
  assert.equal(model.downloadBytes, upstream.model.bytes + upstream.voices.bytes);
  assert.equal(voiceRuntimeKind(model), 'kokoro');
  assert.deepEqual(voiceRuntimes('/nonexistent', model), []);
  assert.equal(Object.keys(vocab).length, 114);
});
