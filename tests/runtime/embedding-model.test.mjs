// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ensureEmbeddingModel } from '../../packages/runtime/src/providers/embedding-model.mjs';

const rt = { ollamaUrl: 'http://127.0.0.1:11435' };
const inventory = (...names) => ({ models: names.map((name) => ({ name })) });

test('an existing memory alias is a no-op with no model or memory changes', async () => {
  const current = inventory('capri-memory:latest');
  const before = structuredClone(current);
  assert.equal(
    await ensureEmbeddingModel(rt, {
      inventory: current,
      requestImpl: async () => assert.fail('No repair request is needed'),
    }),
    current,
  );
  assert.deepEqual(current, before);
});

test('a missing managed alias is recreated on CPU only from its already cached base and verified', async () => {
  const calls = [],
    current = inventory('embeddinggemma:300m'),
    repaired = inventory('embeddinggemma:300m', 'capri-memory:latest');
  const signal = new AbortController().signal;
  const result = await ensureEmbeddingModel(rt, {
    inventory: current,
    signal,
    requestImpl: async (url, options) => {
      calls.push({ url, options });
      return calls.length === 1 ? { status: 'success' } : repaired;
    },
  });
  assert.equal(result, repaired);
  assert.deepEqual(
    calls.map((call) => call.url),
    [rt.ollamaUrl + '/api/create', rt.ollamaUrl + '/api/tags'],
  );
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    model: 'capri-memory:latest',
    from: 'embeddinggemma:300m',
    parameters: { num_gpu: 0 },
    stream: false,
  });
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.signal, signal);
  assert.equal(calls[1].options.signal, signal);
  assert.deepEqual(current, inventory('embeddinggemma:300m'));
});

test('missing base weights and missing custom models ask to download the memory model without replacing them', async () => {
  for (const options of [
    { inventory: inventory() },
    { model: 'custom-memory:latest', inventory: inventory('embeddinggemma:300m') },
  ]) {
    await assert.rejects(
      ensureEmbeddingModel(rt, {
        ...options,
        requestImpl: async () => assert.fail('No weights may be downloaded or substituted'),
      }),
      { code: 'CAPRI_MEMORY_MODEL_MISSING', message: /npm run models:pull -- --embedding-only/ },
    );
  }
  const current = inventory('custom-memory:latest');
  assert.equal(
    await ensureEmbeddingModel(rt, {
      model: 'custom-memory:latest',
      inventory: current,
      requestImpl: async () => assert.fail('Existing custom model must stay untouched'),
    }),
    current,
  );
});

test('a failed or unverified alias creation is a repair failure, not a missing download', async () => {
  for (const [create, reason] of [
    [async () => ({ error: 'Synthetic local failure' }), /server refused it/],
    [async () => ({}), /not listed afterwards/],
    [
      async () => {
        throw new Error('Synthetic connection reset');
      },
      /request failed/,
    ],
  ]) {
    const error = await ensureEmbeddingModel(rt, {
      inventory: inventory('embeddinggemma:300m'),
      requestImpl: async (url) =>
        url.endsWith('/api/create') ? create() : inventory('embeddinggemma:300m'),
    }).catch((error) => error);
    assert.equal(error.code, 'CAPRI_MEMORY_MODEL_REPAIR_FAILED');
    assert.match(error.message, reason);
    assert.match(error.message, /could not be rebuilt from embeddinggemma:300m/);
    assert.doesNotMatch(error.message, /models:pull/);
  }
});

test('cancellation prevents or interrupts repair without advancing to inventory verification', async () => {
  const before = new AbortController();
  before.abort(new Error('Synthetic cancelled before repair'));
  await assert.rejects(
    ensureEmbeddingModel(rt, {
      inventory: inventory('embeddinggemma:300m'),
      signal: before.signal,
      requestImpl: async () => assert.fail('An aborted startup must not start repair'),
    }),
    /Synthetic cancelled before repair/,
  );
  const during = new AbortController();
  let calls = 0;
  await assert.rejects(
    ensureEmbeddingModel(rt, {
      inventory: inventory('embeddinggemma:300m'),
      signal: during.signal,
      requestImpl: async () => {
        calls++;
        during.abort(new Error('Synthetic cancelled during repair'));
        return {};
      },
    }),
    /Synthetic cancelled during repair/,
  );
  assert.equal(calls, 1);
});

test('core awaits verified embeddings before starting the gateway', () => {
  const source = readFileSync(
    new URL('../../packages/runtime/src/providers/core.mjs', import.meta.url),
    'utf8',
  );
  const start = source.slice(
    source.indexOf('export async function startCore('),
    source.indexOf('export async function prewarmAgentRuntime('),
  );
  assert.ok(start.indexOf('await ensureEmbeddingModel(') >= 0);
  assert.ok(start.indexOf('await ensureEmbeddingModel(') < start.indexOf('await startGateway('));
  assert.match(start, /model: settings\.embeddingModel/);
});
