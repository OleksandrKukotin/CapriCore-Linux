// SPDX-License-Identifier: GPL-3.0-only
import { PROFILES } from '../hardware/profiles.mjs';

/** Qwen3.5 tiers were retired; each maps to the tier that replaced it. */
const RETIRED_ALIASES = Object.freeze({
  'capri-qwen3.5:0.8b': 'minimal',
  'capri-qwen3.5:2b': 'balanced',
  'capri-qwen3.5:4b': 'desktop',
  'capri-qwen3.5:9b': 'quality',
});
/** Ministral 3 3B became the balanced tier; its old choice ID keeps the same model. */
const RETIRED_CHOICES = Object.freeze({ 'ministral-3-3b': 'balanced' });

/** bge-m3 was replaced by EmbeddingGemma under a new name, so memory search reindexes. */
const RETIRED_EMBEDDINGS = Object.freeze({ 'capri-embed:latest': 'capri-memory:latest' });

export const isRetiredModel = (model) => Object.hasOwn(RETIRED_ALIASES, model);

/**
 * Point saved local settings at the replacement tier. A retired Qwen model was
 * never downloaded for the replacement, so Settings asks to prepare it first.
 */
export function migrateRetiredModel(saved) {
  const local = Object.hasOwn(RETIRED_EMBEDDINGS, saved?.embeddingModel)
    ? { ...saved, embeddingModel: RETIRED_EMBEDDINGS[saved.embeddingModel] }
    : saved;
  const retired = RETIRED_ALIASES[local?.model];
  const id = retired ?? RETIRED_CHOICES[local?.resourceProfile];
  if (!id) return local;
  const profile = PROFILES.find((item) => item.id === id);
  return {
    ...local,
    model: profile.alias,
    upstreamModel: profile.model,
    resourceProfile: profile.id,
    modelCapabilities: profile.capabilities,
    modelContextLimit: profile.contextLimit,
    contextTokens: Math.min(local.contextTokens ?? profile.contextTokens, profile.contextLimit),
    thinkingDefault: profile.capabilities.includes('thinking') ? 'low' : 'off',
    ...(retired ? { modelSetupRequired: true } : {}),
  };
}
