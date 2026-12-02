// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { writeJsonAtomic } from '../../packages/runtime/src/atomic-json.mjs';
import { loadCoreSettings } from '../../packages/runtime/src/config/settings.mjs';
import { migrateRetiredModel } from '../../packages/runtime/src/config/retired-models.mjs';
import pinned from '../../config/models/llama-models.json' with { type: 'json' };
import { MODEL_CHOICES } from '../../packages/runtime/src/hardware/model-catalog.mjs';
import { applyMemoryModel } from '../../packages/runtime/src/context.mjs';

const defaults = JSON.parse(
  readFileSync(new URL('../../config/core.json', import.meta.url), 'utf8'),
);

test('each retired Qwen tier moves to its replacement and asks to prepare it', () => {
  for (const [model, id, replacement] of [
    ['capri-qwen3.5:0.8b', 'minimal', 'gemma3:1b'],
    ['capri-qwen3.5:2b', 'balanced', 'ministral-3:3b'],
    ['capri-qwen3.5:4b', 'desktop', 'gemma4:e4b'],
    ['capri-qwen3.5:9b', 'quality', 'gemma4:12b'],
  ]) {
    const local = {
      model,
      upstreamModel: model.replace('capri-', ''),
      resourceProfile: id,
      contextTokens: 65536,
      generation: { temperature: 0.7 },
      customFlag: 'keep',
    };
    const migrated = migrateRetiredModel(local);
    assert.equal(migrated.model, replacement, model);
    assert.equal(migrated.upstreamModel, replacement);
    assert.equal(migrated.resourceProfile, id);
    assert.equal(migrated.modelSetupRequired, true);
    assert.equal(migrated.customFlag, 'keep');
    assert.deepEqual(migrated.generation, { temperature: 0.7 });
    assert.ok(migrated.contextTokens <= migrated.modelContextLimit);
    assert.equal(local.model, model, 'The saved object is not modified.');
  }
  assert.equal(migrateRetiredModel({ model: 'capri-qwen3.5:0.8b' }).contextTokens, 32768);
  assert.equal(migrateRetiredModel({ model: 'capri-qwen3.5:4b' }).thinkingDefault, 'low');
  assert.equal(migrateRetiredModel({ model: 'capri-qwen3.5:2b' }).thinkingDefault, 'off');
});

test('the former Ministral choice keeps its downloaded model as the balanced tier', () => {
  const migrated = migrateRetiredModel({
    model: 'ministral-3:3b',
    upstreamModel: 'ministral-3:3b',
    resourceProfile: 'ministral-3-3b',
    contextTokens: 32768,
  });
  assert.equal(migrated.model, 'ministral-3:3b');
  assert.equal(migrated.resourceProfile, 'balanced');
  assert.equal(migrated.modelSetupRequired, undefined);
});

test('a saved bge-m3 memory alias moves to EmbeddingGemma under its new name', () => {
  const migrated = migrateRetiredModel({
    model: 'gemma4:e2b',
    embeddingModel: 'capri-embed:latest',
  });
  assert.equal(migrated.embeddingModel, 'capri-memory:latest');
  assert.equal(migrated.model, 'gemma4:e2b');
  assert.equal(defaults.embeddingModel, 'capri-memory:latest');
  assert.ok(Object.keys(pinned).every((name) => !/bge/i.test(name)));
});

test('current and imported models are left alone', () => {
  for (const local of [
    {},
    { model: 'gemma4:e2b', resourceProfile: 'gemma4-e2b' },
    { model: 'capri-hf-0123456789abcdef01234567:latest', resourceProfile: 'hf-0123' },
  ])
    assert.equal(migrateRetiredModel(local), local);
});

test('loading saved settings applies the migration without rewriting the file', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'capri-retired-'));
  writeJsonAtomic(path.join(directory, 'core.json'), defaults);
  const local = { model: 'capri-qwen3.5:9b', upstreamModel: 'qwen3.5:9b' };
  writeJsonAtomic(path.join(directory, 'core.local.json'), local);
  const settings = loadCoreSettings(directory);
  assert.equal(settings.model, 'gemma4:12b');
  assert.equal(settings.modelSetupRequired, true);
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(directory, 'core.local.json'), 'utf8')),
    local,
  );
});

test('every bundled choice is pinned and no Qwen model remains in the catalog', () => {
  for (const { model } of MODEL_CHOICES) assert.ok(Object.hasOwn(pinned, model), model);
  assert.ok(Object.keys(pinned).every((name) => !/qwen/i.test(name)));
  assert.ok(MODEL_CHOICES.every(({ model, family }) => !/qwen/i.test(model + family)));
});

test('an existing gateway config switches from the bge-m3 alias, but keeps a custom model', () => {
  const managed = { memory: { search: { provider: 'ollama', model: 'capri-embed:latest' } } };
  applyMemoryModel(managed, { embeddingModel: 'capri-memory:latest' });
  assert.equal(managed.memory.search.model, 'capri-memory:latest');
  const custom = { memory: { search: { provider: 'ollama', model: 'my-embedder:latest' } } };
  applyMemoryModel(custom, { embeddingModel: 'capri-memory:latest' });
  assert.equal(custom.memory.search.model, 'my-embedder:latest');
  const remote = { memory: { search: { provider: 'openai', model: 'capri-embed:latest' } } };
  applyMemoryModel(remote, { embeddingModel: 'capri-memory:latest' });
  assert.equal(remote.memory.search.model, 'capri-embed:latest');
  assert.doesNotThrow(() => applyMemoryModel({}, { embeddingModel: 'capri-memory:latest' }));
});
