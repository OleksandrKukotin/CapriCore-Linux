import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dedicatedGpu,
  estimateMemoryBudget,
  profileRamRequirement,
} from '../../packages/runtime/src/hardware/memory-budget.mjs';
import { selectModelChoice } from '../../packages/runtime/src/hardware/model-catalog.mjs';
const hardware = {
  ramBytes: 16 * 2 ** 30,
  availableRamBytes: 10 * 2 ** 30,
  gpus: [{ memoryKind: 'dedicated', vramMiB: 12288, freeVramMiB: 10240 }],
};
const selection = {
  profile: 'balanced',
  downloadModels: true,
  recognition: false,
  router: false,
  voiceMode: 'off',
  conversationLanguage: 'en',
};

test('dedicated GPU selection preserves stable ties, unknown memory and sparse inventories', () => {
  const first = Object.freeze({ memoryKind: 'dedicated', vramMiB: 8192 });
  const second = Object.freeze({ memoryKind: 'dedicated', vramMiB: 8192 });
  const cards = Object.freeze([
    ,
    { memoryKind: 'shared', vramMiB: 32768 },
    { memoryKind: 'dedicated', vramMiB: NaN },
    { memoryKind: 'dedicated', vramMiB: Infinity },
    { memoryKind: 'dedicated', vramMiB: 0 },
    first,
    second,
    { memoryKind: 'dedicated', vramMiB: 4096 },
  ]);
  assert.equal(dedicatedGpu({ gpus: cards }), first);
  for (const value of [{}, { gpus: null }, { gpus: [] }]) assert.equal(dedicatedGpu(value), null);
  assert.equal(cards[5], first);
  assert.equal(cards[6], second);
});

test('single-pass GPU selection matches the prior largest-card rule across varied inventories', () => {
  let seed = 2048;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let count = 0; count < 200; count++) {
    const gpus = Object.freeze(
      Array.from({ length: random() % 21 }, () =>
        Object.freeze({
          memoryKind: ['dedicated', 'shared', 'unknown'][random() % 3],
          vramMiB: [null, undefined, NaN, Infinity, -1, 0, 4096, 8192, 8192, 16384][random() % 10],
        }),
      ),
    );
    const previous =
      gpus
        .filter(
          (gpu) =>
            gpu.memoryKind === 'dedicated' && Number.isFinite(gpu.vramMiB) && gpu.vramMiB > 0,
        )
        .sort((a, b) => b.vramMiB - a.vramMiB)[0] ?? null;
    assert.equal(dedicatedGpu({ gpus }), previous);
  }
});

test('GPU-resident text does not require the CPU-offload RAM target; multiple GPUs are not summed', () => {
  assert.equal(selectModelChoice('quality', hardware).id, 'quality');
  assert.throws(() => selectModelChoice('quality', { ...hardware, gpus: [] }), /32 GiB RAM/);
  assert.throws(
    () =>
      selectModelChoice('quality', {
        ...hardware,
        gpus: [
          { memoryKind: 'dedicated', vramMiB: 6144 },
          { memoryKind: 'dedicated', vramMiB: 6144 },
        ],
      }),
    /32 GiB RAM/,
  );
  assert.equal(
    profileRamRequirement({ id: 'quality', ramGiB: 32, recommendedVramGiB: 12 }, hardware),
    16,
  );
});
test('each selection changes the appropriate memory pool; unknown capacity stays unknown and shortages are visible', () => {
  const base = estimateMemoryBudget(selection, hardware);
  const asr = estimateMemoryBudget({ ...selection, recognition: true }, hardware);
  assert(asr.ram.estimate[1] > base.ram.estimate[1]);
  assert.deepEqual(asr.vram.estimate, base.vram.estimate);
  const voice = estimateMemoryBudget({ ...selection, voiceMode: 'bundled' }, hardware);
  assert(voice.vram.estimate[1] > base.vram.estimate[1]);
  const deferred = estimateMemoryBudget({ ...selection, downloadModels: false }, hardware);
  assert(deferred.vram.estimate[1] < base.vram.estimate[1]);
  const all = estimateMemoryBudget(
    {
      ...selection,
      voiceMode: 'bundled',
      recognition: true,
      router: true,
      conversationLanguage: 'uk',
    },
    hardware,
  );
  assert.equal(all.offload, false);
  assert.equal(all.ram.exceedsAvailable, true);
  assert(all.ram.remaining[0] < 0);
  const unknown = estimateMemoryBudget(selection, {
    ramBytes: 8 * 2 ** 30,
    gpus: [{ memoryKind: 'shared', vramMiB: 8192 }],
  });
  assert.equal(unknown.mode, 'cpu');
  assert.equal(unknown.vram.remaining, null);
  assert.equal(unknown.ram.available, null);
  assert(unknown.ram.estimate[1] > base.ram.estimate[1]);
  const occupied = estimateMemoryBudget(selection, {
    ...hardware,
    gpus: [{ ...hardware.gpus[0], freeVramMiB: 0 }],
  });
  assert.equal(occupied.vram.available, 0);
  assert.equal(occupied.offload, true);
  const unknownFree = estimateMemoryBudget(
    { ...selection, profile: 'quality' },
    {
      ...hardware,
      gpus: [{ memoryKind: 'dedicated', vramMiB: 6144 }],
    },
  );
  assert.equal(unknownFree.vram.available, null);
  assert.equal(unknownFree.vram.exceedsAvailable, true);
});

test('a small VRAM shortage adds proportional spill instead of a full second CPU copy', () => {
  const quality = { ...selection, profile: 'quality' };
  const host = (freeGiB) => ({
    ...hardware,
    gpus: [{ ...hardware.gpus[0], freeVramMiB: freeGiB * 1024 }],
  });
  const full = estimateMemoryBudget(quality, host(12));
  const small = estimateMemoryBudget(quality, host(10.25));
  assert.equal(small.offload, true);
  assert.equal(small.vram.exceedsAvailable, true);
  assert(small.ram.estimate[1] > full.ram.estimate[1]);
  assert(small.ram.estimate[1] - full.ram.estimate[1] < 0.5);
  const emptyGpu = estimateMemoryBudget(quality, host(0));
  const cpu = estimateMemoryBudget(quality, { ...hardware, gpus: [] });
  assert.deepEqual(
    emptyGpu.ram.estimate,
    cpu.ram.estimate,
    'full spill replaces the host allowance',
  );
});

test('optimized 32K voice planning follows CPU decoder fallback rather than falsely rejecting the screenshot configuration', () => {
  const s = {
    ...selection,
    profile: 'desktop',
    recognition: true,
    router: true,
    voiceMode: 'bundled',
    conversationLanguage: 'uk',
  };
  const h = {
    ramBytes: 64 * 2 ** 30,
    availableRamBytes: 31.4 * 2 ** 30,
    gpus: [{ memoryKind: 'dedicated', vramMiB: 12288, freeVramMiB: 10.5 * 1024 }],
  };
  const budget = estimateMemoryBudget(s, h);
  assert.deepEqual(budget.ram.estimate, [8.2, 16.8]);
  assert.deepEqual(budget.vram.estimate, [6.1, 8.8]);
  assert.equal(budget.offload, false);
  assert.equal(budget.ram.exceedsAvailable, false);
  assert.equal(budget.vram.exceedsAvailable, false);
  const cpu = estimateMemoryBudget(s, { ...h, gpus: [] });
  assert.deepEqual(cpu.vram.estimate, [0, 0], 'CPU voice cannot be counted as GPU allocation');
  assert(cpu.ram.estimate[1] > budget.ram.estimate[1]);
  assert.deepEqual(
    estimateMemoryBudget({ ...s, localLoadPercent: 10 }, h),
    budget,
    'a utilization ceiling never reduces weight or KV-cache residency',
  );
});
