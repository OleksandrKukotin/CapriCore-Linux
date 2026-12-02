// SPDX-License-Identifier: GPL-3.0-only
// Downloads the pinned Kokoro-82M ONNX model and voice styles into
// data/speech/kokoro/<version>. Inference runs through onnxruntime-node, so
// there is nothing to unpack or execute: two verified files and a receipt.
import { existsSync, lstatSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import upstream from '../../../config/voice/kokoro-tts-upstream.json' with { type: 'json' };
import { writeJsonAtomic } from '../../runtime/src/atomic-json.mjs';
import { operationLock } from '../../runtime/src/huggingface/artifacts.mjs';
import { fetchArtifact } from './download.mjs';
import { assertDiskSpace, diskFree, noLinks, readJson } from './policy.mjs';

const { version, model, voices } = upstream;
const bundleDirectory = (root) => path.resolve(root, 'data/speech/kokoro');
const receiptName = 'installed.json';
const receipt = { schemaVersion: 1, version, model: model.sha256, voices: voices.sha256 };
export const KOKORO_DOWNLOAD_BYTES = model.bytes + voices.bytes;

function hasFile(folder, spec) {
  const file = path.join(folder, spec.path);
  noLinks(file);
  const info = lstatSync(file);
  return info.isFile() && info.size === spec.bytes;
}

/** Paths of a verified installation, or null. Sizes and the receipt are checked, not hashes. */
export function installedKokoroTts(root) {
  const folder = path.join(bundleDirectory(root), version);
  try {
    const file = path.join(folder, receiptName);
    noLinks(file);
    const saved = readJson(file);
    if (
      !Object.entries(receipt).every(([key, value]) => saved[key] === value) ||
      !hasFile(folder, model) ||
      !hasFile(folder, voices)
    )
      return null;
    return { model: path.join(folder, model.path), voices: path.join(folder, voices.path) };
  } catch {
    return null;
  }
}

export async function installKokoroTts({
  root,
  signal,
  progress = () => {},
  download = fetchArtifact,
} = {}) {
  signal?.throwIfAborted();
  if (typeof root !== 'string' || !path.isAbsolute(root))
    throw new Error('Kokoro installation needs an absolute Capri folder.');
  const base = bundleDirectory(root);
  const target = path.join(base, version);
  const stage = path.join(base, '.install');
  const previous = path.join(stage, 'previous');
  const pending = path.join(stage, 'ready');
  const cleanup = () => {
    noLinks(stage);
    rmSync(stage, { force: true, recursive: true, maxRetries: 3 });
  };
  noLinks(base);
  const unlock = operationLock(base);
  let clean = false;
  try {
    noLinks(target);
    noLinks(previous);
    // Restore the previous directory if the process stopped during the commit.
    if (existsSync(previous) && !existsSync(target)) renameSync(previous, target);
    cleanup();
    const installed = installedKokoroTts(root);
    if (installed) return installed;
    const total = KOKORO_DOWNLOAD_BYTES;
    assertDiskSpace(base, diskFree(base), total + 100 * 1024 ** 2);
    clean = true;
    mkdirSync(pending, { recursive: true });
    progress({ received: 0, total });
    let done = 0;
    for (const [name, spec] of [
      ['model', model],
      ['voices', voices],
    ]) {
      // fetchArtifact verifies the pinned size and SHA-256 before returning.
      const file = await download(spec, path.join(stage, name), {
        signal,
        progress: ({ received }) => progress({ received: done + received, total }),
      });
      signal?.throwIfAborted();
      renameSync(file, path.join(pending, spec.path));
      if (!hasFile(pending, spec)) throw new Error('Invalid Kokoro download.');
      done += spec.bytes;
    }
    writeJsonAtomic(path.join(pending, receiptName), receipt);

    if (existsSync(target)) renameSync(target, previous);
    try {
      renameSync(pending, target);
    } catch (error) {
      clean = false;
      if (existsSync(previous) && !existsSync(target)) renameSync(previous, target);
      clean = true;
      throw error;
    }
    const ready = installedKokoroTts(root);
    if (!ready) throw new Error('Kokoro installation could not be verified.');
    progress({ received: total, total });
    return ready;
  } finally {
    try {
      if (clean) cleanup();
    } finally {
      unlock();
    }
  }
}
