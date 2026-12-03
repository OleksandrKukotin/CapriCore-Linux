import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import { diagnosticState } from '../../../apps/desktop/diagnostics/state.mjs';
import catalog from '../../../config/voice/tts-catalog.json' with { type: 'json' };
import {
  readVoiceSelections,
  selectedVoiceModel,
  VoiceCatalogService,
  voiceDataPath,
  voiceBackendChanged,
  voiceRuntimeKind,
} from '../../../apps/desktop/main/voice/voice-catalog-service.mjs';
import { VoiceTrainingService } from '../../../apps/desktop/main/voice/voice-training-service.mjs';
import { speechModelsInstalled } from '../../../apps/desktop/main/voice/language-models.mjs';
import {
  readVoiceSettings,
  readTrainingSettings,
} from '../../../packages/runtime/src/voice-settings.mjs';

function fixture(t) {
  const parent = path.resolve('.runtime/voice-library-tests');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(path.join(parent, 'case-'));
  const write = (name, value) => {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value),
    );
  };
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write('config/voice/tts-catalog.json', catalog);
  write('config/companion-voice.json', {
    schemaVersion: 1,
    profileDir: 'data/voices/capri/en/exports/original',
  });
  write('config/voice-training.json', {
    engine: 'chatterbox-turbo',
    language: 'en',
    modelDir: 'data/speech/turbo',
    datasetDir: 'data/voices/capri/en',
    training: { minimumFreeVramGiB: 5 },
  });
  write('config/voice/multilingual-runtime.json', {
    tts: {
      directory: 'data/speech/multilingual',
      files: [{ file: 'weights.safetensors', bytes: 3 }],
    },
  });
  write('data/voices/capri/en/exports/original/voice-profile.json', { id: 'original' });
  write('.runtime/voice-training-venv/bin/python', 'fixture');
  write('data/speech/turbo/model-receipt.json', {});
  write('data/speech/multilingual/weights.safetensors', 'abc');
  write('data/voices/capri/en/metadata.csv', 'fixture,'.repeat(30));
  return { root, write };
}

function result(write, jobId) {
  const profileDir = 'data/voices/capri/en/exports/capri-trained-' + jobId;
  write(profileDir + '/voice-profile.json', {
    engine: 'chatterbox-turbo',
    language: 'en',
    adapterSha256: 'a'.repeat(64),
  });
  write('data/speech/training-jobs/' + jobId + '/candidate.json', {
    schemaVersion: 1,
    jobId,
    modelId: 'chatterbox-turbo',
    language: 'en',
    profileDir,
    preview: 'preview.wav',
    quality: 'requires-listening',
  });
  write('data/speech/training-jobs/' + jobId + '/preview.wav', 'RIFF0000WAVEfixture');
}

test('voice library persists independent supported languages and stops speech before switching', async (t) => {
  const { root } = fixture(t);
  let stopped = 0;
  const library = new VoiceCatalogService({ root, beforeChange: async () => stopped++ });
  assert.equal(library.snapshot().models.length, catalog.models.length);
  await library.select({ language: 'en', modelId: 'chatterbox-multilingual-v3' });
  await library.select({ language: 'de', modelId: 'chatterbox-multilingual-v3' });
  const restored = new VoiceCatalogService({ root }).snapshot();
  assert.equal(restored.selections.en, 'chatterbox-multilingual-v3');
  assert.equal(restored.selections.de, 'chatterbox-multilingual-v3');
  assert.equal(stopped, 2);
  await assert.rejects(
    library.select({ language: 'de', modelId: 'chatterbox-turbo' }),
    /does not support/,
  );
  assert.throws(() => voiceDataPath(root, '../outside'), /Invalid/);
});

test('Brazilian Portuguese uses its own Chatterbox weights and keeps the shared Portuguese voice separate', (t) => {
  const { root, write } = fixture(t);
  const brazilian = selectedVoiceModel(root, 'pt-BR');
  const portuguese = selectedVoiceModel(root, 'pt');
  assert.equal(brazilian.id, 'chatterbox-multilingual-pt-br');
  assert.equal(portuguese.id, 'chatterbox-multilingual-v3');
  assert.equal(voiceBackendChanged(root, 'pt', 'pt-BR'), true);
  assert.equal(speechModelsInstalled(root, 'pt'), true);
  assert.equal(speechModelsInstalled(root, 'pt-BR'), false);

  const config = path.join(root, 'config/voice/multilingual-runtime.json');
  const specs = JSON.parse(readFileSync(config, 'utf8'));
  specs[brazilian.component] = {
    directory: 'data/speech/multilingual-pt-br',
    files: [{ file: 'weights.safetensors', bytes: 3 }],
  };
  write('config/voice/multilingual-runtime.json', specs);
  write('data/speech/multilingual-pt-br/weights.safetensors', 'xyz');
  assert.equal(speechModelsInstalled(root, 'pt-BR'), true);
});

test('voice installation checks free space and cancellation releases the shared installer lock', async (t) => {
  const { root } = fixture(t);
  const kokoro = { modelId: 'kokoro-82m-v1.0', language: 'en' };
  const insufficient = new VoiceCatalogService({ root, free: () => 1 });
  assert.throws(() => insufficient.install(kokoro), /space/i);
  const library = new VoiceCatalogService({
    root,
    free: () => 20 * 1024 ** 3,
    installKokoro: ({ signal }) =>
      new Promise((resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      ),
  });
  library.install(kokoro);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await library.close();
  assert.equal(library.snapshot().phase, 'cancelled');
  assert.equal(library.busy(), false);
  assert.equal(existsSync(path.join(root, '.runtime/installer/install.lock.json')), false);
  assert.throws(() => insufficient.install(kokoro), /space/i);
});

test('voice download failures keep a fixed reason without raw output or secrets', async (t) => {
  const { root } = fixture(t);
  const canary = 'PRIVATE-ERROR-TEXT-credential-983174';
  const library = new VoiceCatalogService({
    root,
    free: () => 20 * 1024 ** 3,
    installKokoro: async () => {
      const error = new Error('Component failed: ' + canary);
      error.outputTail = 'The speech model download could not finish. ' + canary;
      error.exitCode = 1;
      throw error;
    },
  });
  library.install({ modelId: 'kokoro-82m-v1.0', language: 'en' });
  await library.task;
  const status = library.snapshot();
  assert.equal(status.phase, 'error');
  assert.equal(status.errorCode, 'CAPRI_VOICE_MODEL_DOWNLOAD');
  assert.equal(library.busy(), false);
  assert.equal(existsSync(path.join(root, '.runtime/installer/install.lock.json')), false);
  const state = diagnosticState(library.diagnostics());
  assert.equal(state.lastFailure.code, status.errorCode);
  assert.equal(state.lastFailure.exitCode, 1);
  assert.equal((JSON.stringify(status) + JSON.stringify(state)).includes(canary), false);
});

test('a saved Qwen3-TTS selection moves to the system voice, or to the default without one', (t) => {
  const { root, write } = fixture(t);
  write('data/speech/voice-selections.json', {
    schemaVersion: 1,
    languages: { en: 'qwen3-tts-0.6b-base', de: 'chatterbox-multilingual-v3' },
  });
  const models = catalog.models;
  assert.deepEqual(readVoiceSelections(root, models), {
    en: 'espeak-ng-system',
    de: 'chatterbox-multilingual-v3',
  });
  const withoutSystemVoice = models.filter(({ id }) => id !== 'espeak-ng-system');
  assert.deepEqual(readVoiceSelections(root, withoutSystemVoice), {
    de: 'chatterbox-multilingual-v3',
  });
  assert.ok(catalog.models.every(({ id, backend }) => !/qwen/i.test(id + backend)));
});

test('choosing recordings drafts text without approving it and commits the reviewed batch once', async (t) => {
  const { root, write } = fixture(t);
  const source = path.join(root, 'selected-recordings');
  mkdirSync(source);
  const rows = Array.from({ length: 4 }, (_, index) => ({
    id: `clip-${index}`,
    file: `raw/clip-${index}.wav`,
    text: index ? 'Automatic draft.' : '',
    split: index === 3 ? 'reference' : '',
    referenceEligible: index === 3,
  }));
  const sample = Buffer.from('selected WAV fixture');
  const samplePath = path.join(source, 'clip-0.wav');
  writeFileSync(samplePath, sample);
  rows[0].sha256 = createHash('sha256').update(sample).digest('hex');
  let imported;
  const service = new VoiceTrainingService({
    root,
    draftRun: async (input) => {
      assert.equal(input.source, source);
      return { rows, rawAtRoot: true };
    },
    importRun: async (input) => {
      assert.equal(imported, undefined);
      imported = input;
      write('data/voices/capri/en/imports/' + input.importId + '/import-receipt.json', {
        schemaVersion: 1,
        importId: input.importId,
        clips: 4,
        seconds: 12,
        reviewed: true,
      });
    },
  });
  const { draft } = await service.chooseDataset(source);
  assert.equal(draft.clips[0].file, 'clip-0.wav');
  assert.equal(draft.clips[3].reference, true);
  assert.equal(imported, undefined);
  assert.ok(!JSON.stringify(service.snapshot()).includes('Automatic draft'));
  await assert.rejects(service.recordingAudio({ id: 'another-draft', index: 0 }), /again/);
  assert.deepEqual(
    (await service.recordingAudio({ id: draft.id, index: 0 })).audio,
    Uint8Array.from(sample),
  );
  writeFileSync(samplePath, 'changed recording');
  await assert.rejects(service.recordingAudio({ id: draft.id, index: 0 }), /changed/);
  writeFileSync(samplePath, sample);
  const texts = draft.clips.map((clip) => clip.text);
  await assert.rejects(
    service.approveRecordings({ id: draft.id, texts, reference: 3 }),
    /transcript/,
  );
  texts[0] = 'Manually corrected.';
  await assert.rejects(
    service.approveRecordings({ id: draft.id, texts, reference: 0 }),
    /neutral reference/,
  );
  await service.approveRecordings({ id: draft.id, texts, reference: 3 });
  assert.equal(imported.reviewed[0].text, 'Manually corrected.');
  assert.ok(imported.reviewed.every((row) => row.approved === 'yes'));
  assert.equal(imported.rawAtRoot, true);
  await assert.rejects(service.approveRecordings({ id: draft.id, texts, reference: 3 }), /again/);
});

test('dataset import changes only the validated dataset after success and exposes no source path', async (t) => {
  const { root, write } = fixture(t);
  const source = path.join(root, 'reviewed-input');
  mkdirSync(source);
  const service = new VoiceTrainingService({
    root,
    importRun: async ({ importId }) => {
      write('data/voices/capri/en/imports/' + importId + '/import-receipt.json', {
        schemaVersion: 1,
        importId,
        clips: 4,
        seconds: 20,
        reviewed: true,
      });
      write('data/voices/capri/en/imports/' + importId + '/metadata.csv', 'fixture,'.repeat(30));
    },
  });
  await service.importDataset({ source });
  const config = readTrainingSettings(root);
  assert.match(config.datasetDir, /^data\/voices\/capri\/en\/imports\/[a-f0-9-]+$/);
  assert.equal(config.allowProvisionalTranscripts, false);
  assert.equal(service.busy(), false);
  assert.equal(service.snapshot().available, true);
  assert.ok(!JSON.stringify(service.snapshot()).includes(source));
  const failed = new VoiceTrainingService({
    root,
    importRun: async () => {
      throw new Error('invalid');
    },
  });
  await assert.rejects(failed.importDataset({ source }), /invalid/);
  assert.deepEqual(readTrainingSettings(root), config);
  assert.equal(
    JSON.parse(readFileSync(path.join(root, 'config/voice-training.json'))).datasetDir,
    'data/voices/capri/en',
  );
});

test('voice switch failure preserves saved selection and missing weights remain unselectable', async (t) => {
  const { root, write } = fixture(t);
  const library = new VoiceCatalogService({
    root,
    beforeChange: async () => {
      throw new Error('busy');
    },
  });
  await assert.rejects(library.select({ language: 'en', modelId: 'chatterbox-turbo' }), /busy/);
  assert.deepEqual(library.snapshot().selections, {});
  write('data/speech/multilingual/weights.safetensors', 'corrupt length');
  await assert.rejects(
    library.select({ language: 'de', modelId: 'chatterbox-multilingual-v3' }),
    /Install/,
  );
});

test('one-click training produces a preview candidate and applies only on explicit selection', async (t) => {
  const { root, write } = fixture(t);
  write('data/speech/voice-selections.json', {
    schemaVersion: 1,
    languages: { en: 'espeak-ng-system', de: 'chatterbox-multilingual-v3' },
  });
  const phases = [];
  let stopped = 0;
  const service = new VoiceTrainingService({
    root,
    before: async () => stopped++,
    emit: (event) => phases.push(event.phase),
    run: async ({ jobId, onProgress }) => {
      onProgress({ stage: 'training', epoch: 1 });
      result(write, jobId);
    },
  });
  service.start({ modelId: 'chatterbox-turbo', language: 'en' });
  await service.task;
  assert.equal(service.snapshot().phase, 'review');
  assert.equal(readVoiceSettings(root).profileDir, 'data/voices/capri/en/exports/original');
  assert.equal(service.preview().mimeType, 'audio/wav');
  await service.apply();
  assert.equal(service.snapshot().phase, 'applied');
  assert.match(readVoiceSettings(root).profileDir, /capri-trained-/);
  assert.equal(stopped, 2);
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(root, 'data/speech/voice-selections.json'))).languages,
    { en: 'chatterbox-turbo', de: 'chatterbox-multilingual-v3' },
  );
  assert.equal(
    JSON.parse(readFileSync(path.join(root, 'config/companion-voice.json'))).profileDir,
    'data/voices/capri/en/exports/original',
  );
  assert.ok(phases.includes('training'));
});

test('cancellation stops the worker and permits a later training run', async (t) => {
  const { root } = fixture(t);
  const service = new VoiceTrainingService({
    root,
    run: async ({ signal }) =>
      new Promise((resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      ),
  });
  service.start();
  await new Promise((resolve) => setImmediate(resolve));
  service.cancel();
  await service.task;
  assert.equal(service.snapshot().phase, 'cancelled');
  service.run = async ({ onProgress }) => onProgress({ stage: 'no-improvement' });
  service.start();
  await service.task;
  assert.equal(service.snapshot().phase, 'no-improvement');
});

test('training cannot use unsupported model recipes or provisional datasets', (t) => {
  const { root, write } = fixture(t);
  const service = new VoiceTrainingService({ root });
  assert.throws(
    () => service.start({ modelId: 'chatterbox-multilingual-v3', language: 'de' }),
    /compatible fine-tuning/,
  );
  write('config/voice-training.json', {
    engine: 'chatterbox-turbo',
    language: 'en',
    allowProvisionalTranscripts: true,
  });
  assert.equal(service.snapshot().available, false);
  assert.throws(() => service.start(), /reviewed English/);
});

test('failed activation rolls the voice profile back and retains the candidate', async (t) => {
  const { root, write } = fixture(t);
  const previousSelections = {
    schemaVersion: 1,
    languages: { en: 'espeak-ng-system', de: 'chatterbox-multilingual-v3' },
  };
  write('data/speech/voice-selections.json', previousSelections);
  const service = new VoiceTrainingService({
    root,
    ready: async () => {
      throw new Error('warmup failed');
    },
    run: async ({ jobId }) => result(write, jobId),
  });
  service.start();
  await service.task;
  await assert.rejects(service.apply(), /warmup failed/);
  assert.equal(service.snapshot().phase, 'review');
  assert.equal(
    JSON.parse(readFileSync(path.join(root, 'config/companion-voice.json'))).profileDir,
    'data/voices/capri/en/exports/original',
  );
  assert.equal(existsSync(path.join(root, 'config/companion-voice.local.json')), false);
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(root, 'data/speech/voice-selections.json'))),
    previousSelections,
  );
});

test('voice local overrides reject extra properties and survive replacement of release defaults', (t) => {
  const { root, write } = fixture(t);
  const uuid = '11111111-1111-1111-1111-111111111111';
  const profileDir = 'data/voices/capri/en/exports/capri-trained-' + uuid;
  write('config/companion-voice.local.json', { schemaVersion: 1, profileDir });
  assert.equal(readVoiceSettings(root).profileDir, profileDir);
  write('config/companion-voice.json', {
    schemaVersion: 1,
    profileDir: 'data/voices/capri/en/exports/capri-en-v1',
    cpuThreads: 4,
  });
  assert.equal(readVoiceSettings(root).profileDir, profileDir);
  assert.equal(readVoiceSettings(root).cpuThreads, 4);
  write('config/companion-voice.local.json', { schemaVersion: 1, profileDir, port: 9999 });
  assert.throws(() => readVoiceSettings(root), /Invalid local voice selection/);
  write('config/voice-training.local.json', { schemaVersion: 1, datasetDir: '../private' });
  assert.throws(() => readTrainingSettings(root), /Invalid local voice selection/);
});

test('restored jobs report interruption and candidate path tampering is rejected', async (t) => {
  const { root, write } = fixture(t);
  const jobId = '11111111-1111-1111-1111-111111111111';
  write('data/speech/voice-training-status.json', { phase: 'training', jobId });
  assert.equal(new VoiceTrainingService({ root }).snapshot().phase, 'interrupted');
  result(write, jobId);
  write('data/speech/voice-training-status.json', { phase: 'review', jobId });
  write('data/speech/training-jobs/' + jobId + '/candidate.json', {
    schemaVersion: 1,
    jobId,
    modelId: 'chatterbox-turbo',
    language: 'en',
    profileDir: '../outside',
    preview: 'preview.wav',
    quality: 'requires-listening',
  });
  const service = new VoiceTrainingService({ root });
  assert.throws(() => service.preview(), /candidate is invalid/);
  await assert.rejects(service.apply(), /candidate is invalid/);
});

test('concurrent service instances cannot start a second training worker', async (t) => {
  const { root } = fixture(t);
  let finish;
  const service = new VoiceTrainingService({
    root,
    run: async ({ onProgress }) => {
      await new Promise((resolve) => (finish = resolve));
      onProgress({ stage: 'no-improvement' });
    },
  });
  service.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.throws(() => new VoiceTrainingService({ root }).start(), /already running/);
  finish();
  await service.task;
});

test('a saved voice for the retired Russian language is ignored instead of breaking voice settings', (t) => {
  const { root, write } = fixture(t);
  write('data/speech/voice-selections.json', {
    schemaVersion: 1,
    languages: { ru: 'chatterbox-multilingual-v3', de: 'chatterbox-multilingual-v3' },
  });
  assert.deepEqual(readVoiceSelections(root, catalog.models), {
    de: 'chatterbox-multilingual-v3',
  });
});
