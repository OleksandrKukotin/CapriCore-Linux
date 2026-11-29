// SPDX-License-Identifier: GPL-3.0-only
import { existsSync, statSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  noLinks,
  readJson,
  diskFree,
  assertDiskSpace,
} from '../../packages/installer/src/policy.mjs';
import { installationLock } from '../../packages/installer/src/lock.mjs';
import { runCommand } from '../../packages/installer/src/commands.mjs';
import { processStartedAt } from '../../packages/runtime/src/host/processes.mjs';
import {
  readVoiceSettings,
  readTrainingSettings,
} from '../../packages/runtime/src/voice-settings.mjs';
import { writeJsonAtomic } from './storage.mjs';
import builtinCatalog from '../../config/tts-catalog.json' with { type: 'json' };
import languages from '../shared/languages.json' with { type: 'json' };
import { privateLogRecord } from '../../packages/runtime/src/privacy-log.mjs';
import { isPlatformUnavailable } from '../../packages/runtime/src/host/platform.mjs';
import { writePrivateBytesAtomic } from '../../packages/runtime/src/safe-file.mjs';
import { speechSetup } from '../../packages/installer/src/speech-setup.mjs';
import { probeHardware } from '../../packages/runtime/src/hardware/probe.mjs';
import { voiceRocmSupported } from '../../packages/runtime/src/hardware/voice-gpu.mjs';
import { voiceRuntimeEnvironment } from '../../integrations/voice_runtime/environment.mjs';
import {
  breezeSupported,
  installBreezeTts,
  installedBreezeTts,
} from '../../packages/installer/src/breeze-tts-install.mjs';
import {
  BREEZE_PROFILE_ERROR,
  loadBreezeProfile,
  prepareBreezeProfile,
  saveBreezeProfile,
} from './breeze-voice.mjs';
import { ESPEAK_BACKEND, ESPEAK_MISSING, EspeakVoice } from './espeak-voice.mjs';
import { KOKORO_BACKEND } from './kokoro-voice.mjs';
import {
  installKokoroTts,
  installedKokoroTts,
} from '../../packages/installer/src/kokoro-tts-install.mjs';

const qwenGpuVersions = { rocm: 'rocm7.2.1' };
const voiceDefaults = {
  en: 'chatterbox-turbo',
  multilingual: 'chatterbox-multilingual-v3',
  ...Object.fromEntries(
    languages.filter((item) => item.voiceModel).map((item) => [item.id, item.voiceModel]),
  ),
};

function qwenGpuRuntime(root, backend) {
  try {
    const folder = `.runtime/qwen-tts-${backend}-venv`;
    const receipt = readJson(voiceDataPath(root, `${folder}/${backend}-ready.json`));
    const python = voiceDataPath(root, `${folder}/bin/python`);
    if (
      receipt.schemaVersion === 1 &&
      receipt.backend === qwenGpuVersions[backend] &&
      existsSync(python)
    )
      return {
        backend,
        python,
        env: backend === 'rocm' ? { ROCM_SDK_TARGET_FAMILY: 'custom' } : {},
      };
  } catch {}
  return null;
}

export function voiceRuntimeKind(model) {
  if (model.backend === 'chatterbox-turbo') return 'turbo';
  if (model.backend === 'qwen3-tts') return 'qwen3-tts';
  if (model.backend === 'breeze-tts') return 'breeze-tts';
  if (model.backend === ESPEAK_BACKEND) return ESPEAK_BACKEND;
  if (model.backend === KOKORO_BACKEND) return KOKORO_BACKEND;
  return model.component ?? 'multilingual-v3';
}

function voiceFilesInstalled(root, spec) {
  return spec.files.every((item) => {
    const file = voiceDataPath(root, spec.directory + '/' + item.file);
    const info = statSync(file);
    return info.isFile() && info.size === item.bytes;
  });
}

/** Whether the one Qwen voice model's pinned files are installed. */
export function qwenVoiceFilesInstalled(root, configRoot) {
  return voiceFilesInstalled(
    root,
    readJson(path.join(configRoot, 'config', 'qwen-tts-upstream.json')),
  );
}

function installFailure(error, stage) {
  const detail = String(error?.outputTail ?? error?.message ?? '').slice(-16384);
  const record = privateLogRecord(detail, { service: 'voice-catalog', stage });
  const codes = [
    [/does not match pinned Python|pinned Python.*unavailable/i, 'CAPRI_VOICE_PYTHON_VERSION'],
    [/reference voice.*missing|reference voice.*original Setup/i, 'CAPRI_VOICE_REFERENCE_MISSING'],
    [/AMD ROCm packages could not be downloaded or verified/i, 'CAPRI_VOICE_ROCM_DOWNLOAD'],
    [/speech dependencies could not be installed/i, 'CAPRI_VOICE_DEPENDENCIES'],
    [/speech runtime verification failed/i, 'CAPRI_VOICE_RUNTIME_VERIFICATION'],
    [/speech model download could not finish/i, 'CAPRI_VOICE_MODEL_DOWNLOAD'],
    [/Voice installation could not be verified/i, 'CAPRI_VOICE_MODEL_VERIFICATION'],
  ];
  record.event = 'failure';
  record.code ??=
    codes.find(([pattern]) => pattern.test(detail))?.[1] ?? 'CAPRI_VOICE_INSTALL_FAILED';
  if (Number.isInteger(error?.exitCode)) record.exitCode = error.exitCode;
  return record;
}

export function voiceDataPath(root, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || /[:\x00-\x1f]/.test(relative))
    throw new Error('Invalid voice data path.');
  const base = path.resolve(root),
    file = path.resolve(base, relative);
  if (!file.startsWith(base + path.sep)) throw new Error('Invalid voice data path.');
  noLinks(file);
  return file;
}

// Languages CapriCore-Linux no longer supports. Their saved voice choices are
// dropped, not treated as an invalid file, so the next save cleans them up.
const RETIRED_VOICE_LANGUAGES = new Set(['ru']);

export function readVoiceSelections(root, models) {
  const file = voiceDataPath(root, 'data/speech/voice-selections.json');
  if (!existsSync(file)) return {};
  const value = readJson(file);
  if (
    value.schemaVersion !== 1 ||
    !value.languages ||
    typeof value.languages !== 'object' ||
    Array.isArray(value.languages)
  )
    throw new Error('The saved voice selection is invalid.');
  const languages = Object.fromEntries(
    Object.entries(value.languages).filter(([language]) => !RETIRED_VOICE_LANGUAGES.has(language)),
  );
  for (const [language, modelId] of Object.entries(languages)) {
    if (!models.some((model) => model.id === modelId && model.languages.includes(language)))
      throw new Error('The saved voice selection needs a compatible model.');
  }
  return languages;
}

export function selectedVoiceModel(root, language, configRoot = root) {
  const file = path.join(configRoot, 'config/tts-catalog.json');
  const models = existsSync(file) ? readJson(file).models : builtinCatalog.models;
  const selected =
    readVoiceSelections(root, models)[language] ??
    voiceDefaults[language] ??
    voiceDefaults.multilingual;
  const model = models.find((item) => item.id === selected && item.languages.includes(language));
  if (!model) throw new Error('Selected voice model does not support this language.');
  return model;
}

export function voiceRuntimes(root, model) {
  // Native backends run outside the Python voice worker.
  if (['breeze-tts', ESPEAK_BACKEND, KOKORO_BACKEND].includes(model.backend)) return [];
  if (model.backend !== 'qwen3-tts')
    return [
      {
        python: path.join(root, '.runtime/voice-training-venv/bin/python'),
        env: voiceRuntimeEnvironment(root),
      },
    ];
  return [
    qwenGpuRuntime(root, 'rocm'),
    {
      backend: 'cpu',
      python: path.join(root, '.runtime/qwen-tts-venv/bin/python'),
      env: {},
    },
  ].filter(Boolean);
}

export function voiceRuntime(root, model, deviceKey = 'auto') {
  const runtimes = voiceRuntimes(root, model);
  if (deviceKey === 'auto' || model.backend !== 'qwen3-tts') return runtimes[0];
  const runtime = runtimes.find(({ backend }) => backend === deviceKey.split(':', 1)[0]);
  if (!runtime)
    throw new Error(
      'The selected voice GPU runtime is missing. Install acceleration or choose another device in Model devices.',
    );
  return runtime;
}

export function voicePython(root, model) {
  return voiceRuntime(root, model)?.python;
}

/** Cross-family switches must restart Python; its dependency sets are isolated. */
export function voiceBackendChanged(root, previousLanguage, nextLanguage, configRoot = root) {
  if (previousLanguage === 'off' || nextLanguage === 'off') return false;
  const previous = selectedVoiceModel(root, previousLanguage, configRoot);
  const next = selectedVoiceModel(root, nextLanguage, configRoot);
  return voiceRuntimeKind(previous) !== voiceRuntimeKind(next);
}

export class VoiceCatalogService {
  constructor({
    root,
    configRoot = root,
    emit = () => {},
    beforeChange = async () => {},
    run = runCommand,
    free = diskFree,
    hardware = probeHardware,
    prepare = (options) =>
      import('../../packages/installer/src/voice-catalog-prepare.mjs').then((module) =>
        module.prepareVoiceCatalog(options),
      ),
    ownerStamp = () => processStartedAt(process.pid),
    installBreeze = installBreezeTts,
    installKokoro = installKokoroTts,
    systemVoice = new EspeakVoice(),
    findUv,
  }) {
    Object.assign(this, {
      root,
      configRoot,
      emit,
      beforeChange,
      run,
      free,
      hardware,
      prepare,
      ownerStamp,
      installBreeze,
      installKokoro,
      systemVoice,
      findUv,
    });
    this.models = readJson(path.join(configRoot, 'config/tts-catalog.json')).models;
    this.applying = false;
    this.task = null;
    this.controller = null;
    this.value = {
      phase: 'idle',
      stage: null,
      progress: null,
      installingModelId: null,
      installingLanguage: null,
      error: null,
      errorCode: null,
      lastFailure: null,
    };
  }
  installed(model) {
    try {
      if (model.backend === 'breeze-tts') return Boolean(installedBreezeTts(this.root));
      if (model.backend === ESPEAK_BACKEND) return Boolean(this.systemVoice.executable());
      if (model.backend === KOKORO_BACKEND) return Boolean(installedKokoroTts(this.root));
      const companion = readVoiceSettings(this.root, { configRoot: this.configRoot });
      const profile = voiceDataPath(this.root, companion.profileDir);
      if (
        !existsSync(path.join(profile, 'voice-profile.json')) ||
        !existsSync(voicePython(this.root, model))
      )
        return false;
      if (model.id === 'chatterbox-turbo') {
        const training = readTrainingSettings(this.root, { configRoot: this.configRoot });
        return existsSync(voiceDataPath(this.root, training.modelDir + '/model-receipt.json'));
      }
      if (model.backend === 'qwen3-tts')
        return qwenVoiceFilesInstalled(this.root, this.configRoot, model);
      return voiceFilesInstalled(
        this.root,
        readJson(path.join(this.configRoot, 'config/multilingual-runtime.json'))[
          model.component ?? 'tts'
        ],
      );
    } catch {
      return false;
    }
  }
  snapshot() {
    const selections = readVoiceSelections(this.root, this.models);
    const breeze = loadBreezeProfile(this.root);
    return {
      schemaVersion: 1,
      ...this.value,
      phase: this.applying ? 'applying' : this.value.phase,
      selections,
      qwenRocmReady: Boolean(qwenGpuRuntime(this.root, 'rocm')),
      qwenRocmSupported: this.qwenRocmSupported === true,
      breezeSupported,
      breezeVoice: breeze ? { name: breeze.name } : null,
      models: this.models.map((model) => ({ ...model, installed: this.installed(model) })),
      defaults: voiceDefaults,
    };
  }
  async refresh() {
    this.qwenRocmSupported ??= await Promise.resolve()
      .then(() => this.hardware())
      .then(voiceRocmSupported)
      .catch(() => false);
    return this.snapshot();
  }
  async select({ language, modelId } = {}) {
    if (this.busy()) throw new Error('Wait for the voice operation to finish.');
    const model = this.models.find(
      (item) => item.id === modelId && item.languages.includes(language),
    );
    if (!model) throw new Error('This voice model does not support the selected language.');
    if (!this.installed(model)) throw new Error('Install this voice model before selecting it.');
    if (model.backend === 'breeze-tts' && !loadBreezeProfile(this.root))
      throw new Error(BREEZE_PROFILE_ERROR);
    this.applying = true;
    try {
      // Fails before saving when eSpeak has no voice for this language.
      if (model.backend === ESPEAK_BACKEND) await this.systemVoice.prepare(language);
      await this.beforeChange();
      const languages = readVoiceSelections(this.root, this.models);
      languages[language] = modelId;
      writeJsonAtomic(voiceDataPath(this.root, 'data/speech/voice-selections.json'), {
        schemaVersion: 1,
        languages,
      });
    } finally {
      this.applying = false;
    }
    const value = this.snapshot();
    this.emit({ type: 'voice-catalog.status', ...value });
    return value;
  }
  async importBreezeVoice(source) {
    if (this.busy()) throw new Error('Wait for the voice operation to finish.');
    const profile = prepareBreezeProfile(source);
    this.applying = true;
    try {
      await this.beforeChange();
      saveBreezeProfile(this.root, profile);
    } finally {
      this.applying = false;
    }
    return this.publish({});
  }
  busy() {
    return Boolean(this.applying || this.task);
  }
  diagnostics() {
    return {
      phase: this.value.phase,
      stage: this.value.stage,
      modelId: this.value.installingModelId,
      language: this.value.installingLanguage,
      progress: this.value.progress,
      lastFailure: this.value.lastFailure,
    };
  }
  publish(patch) {
    Object.assign(this.value, patch);
    const value = this.snapshot();
    this.emit({ type: 'voice-catalog.status', ...value });
    return value;
  }
  install({ modelId, language, rocm = false, acceptLicense = false } = {}) {
    if (this.busy()) throw new Error('Wait for the voice operation to finish.');
    const model = this.models.find(
      (item) => item.id === modelId && item.languages.includes(language),
    );
    if (model?.backend === ESPEAK_BACKEND) throw new Error(ESPEAK_MISSING);
    if (model?.backend === KOKORO_BACKEND) {
      if (this.root !== this.configRoot)
        throw new Error('Installation is unavailable in interface verification.');
      return this.downloadBundle(model, language, this.installKokoro, 'kokoro-download');
    }
    if (model?.backend === 'breeze-tts') {
      if (acceptLicense !== true) throw new Error('Accept the Breeze TTS 2 model license.');
      if (!breezeSupported) throw new Error('Breeze TTS 2 has no Linux build yet.');
      if (this.root !== this.configRoot)
        throw new Error('Installation is unavailable in interface verification.');
      return this.downloadBundle(model, language, this.installBreeze, 'breeze-download');
    }
    if (!model || model.backend !== 'qwen3-tts')
      throw new Error('Use Install and enable in Languages for the Chatterbox voice models.');
    if (typeof rocm !== 'boolean') throw new Error('Invalid voice acceleration request.');
    if (rocm && !this.installed(model))
      throw new Error('Download the Qwen voice model before installing AMD ROCm acceleration.');
    const acceleration = rocm ? 'rocm' : null;
    if (this.root !== this.configRoot)
      throw new Error('Installation is unavailable in interface verification.');
    const cache = voiceDataPath(this.root, '.runtime/installer');
    mkdirSync(cache, { recursive: true });
    const unlock = installationLock(cache);
    try {
      assertDiskSpace(
        this.root,
        this.free(this.root),
        acceleration ? 12 * 1024 ** 3 : model.minimumFreeBytes,
      );
    } catch (error) {
      unlock();
      throw error;
    }
    const controller = new AbortController();
    this.controller = controller;
    this.publish({
      phase: 'installing',
      installingModelId: modelId,
      installingLanguage: language,
      rocm,
      stage: 'python',
      progress: null,
      error: null,
      errorCode: null,
      lastFailure: null,
    });
    this.task = Promise.resolve()
      .then(async () => {
        if (rocm && !(await this.refresh()).qwenRocmSupported)
          throw new Error('AMD ROCm acceleration requires a supported Radeon GPU.');
        controller.signal.throwIfAborted();
        await this.beforeChange();
        controller.signal.throwIfAborted();
        const signal = controller.signal;
        await this.prepare({ root: this.root, env: process.env, signal, execute: this.run });
        signal.throwIfAborted();
        const setup = speechSetup({
          root: this.root,
          signal,
          findUv: this.findUv,
          execute: (file, args, options) =>
            this.run(file, args, { ...options, timeoutMs: 2 * 60 * 60 * 1000 }),
          stage: (stage) => this.publish({ stage, progress: null }),
          output: (line) => {
            // qwen_provision reports {"stage":"models","progress":<percent>}.
            try {
              const { stage, progress } = JSON.parse(line);
              if (stage === 'models')
                this.publish({ stage, progress: Number.isFinite(progress) ? progress : null });
            } catch {}
          },
        });
        await setup.qwen({ rocm });
        signal.throwIfAborted();
        if (!this.installed(model) || (acceleration && !qwenGpuRuntime(this.root, acceleration)))
          throw new Error('Voice installation could not be verified.');
        this.publish({ phase: 'ready', stage: null, progress: 100, error: null });
      })
      .catch((error) => {
        const failure = controller.signal.aborted ? null : installFailure(error, this.value.stage);
        if (failure) {
          try {
            writePrivateBytesAtomic(
              path.join(this.root, 'logs/voice-catalog.jsonl'),
              Buffer.from(JSON.stringify({ ...failure, time: new Date().toISOString() }) + '\n'),
            );
          } catch {
            /* Diagnostic storage must not prevent retry or lock cleanup. */
          }
        }
        let message = 'Voice installation failed. Retry or save a diagnostic report.';
        if (isPlatformUnavailable(error)) message = error.message;
        else if (rocm && !this.qwenRocmSupported)
          message = 'AMD ROCm acceleration requires a supported Radeon GPU.';
        else if (acceleration && this.value.stage?.startsWith(`${acceleration}-`))
          message = 'Could not download or verify AMD ROCm packages. Retry to resume the download.';
        else if (acceleration && this.value.stage === 'verify')
          message = 'Could not start AMD ROCm acceleration. Check your Radeon GPU and AMD driver.';
        this.publish({
          phase: controller.signal.aborted ? 'cancelled' : 'error',
          stage: null,
          lastFailure: failure,
          errorCode: failure?.code ?? null,
          error: controller.signal.aborted ? null : message,
        });
      })
      .finally(() => {
        this.task = null;
        this.controller = null;
        unlock();
      });
    return this.snapshot();
  }
  /** Downloads a self-contained voice (Breeze, Kokoro) with progress and cancel. */
  downloadBundle(model, language, install, stage) {
    if (this.installed(model)) return this.snapshot();
    const cache = voiceDataPath(this.root, '.runtime/installer');
    mkdirSync(cache, { recursive: true });
    const unlock = installationLock(cache);
    const controller = new AbortController();
    try {
      assertDiskSpace(this.root, this.free(this.root), model.minimumFreeBytes);
    } catch (error) {
      unlock();
      throw error;
    }
    this.controller = controller;
    this.publish({
      phase: 'installing',
      stage,
      installingModelId: model.id,
      installingLanguage: language,
      progress: null,
      rocm: false,
      error: null,
      errorCode: null,
      lastFailure: null,
    });
    this.task = Promise.resolve()
      .then(() =>
        install({
          root: this.root,
          signal: controller.signal,
          progress: (progress) => this.publish({ progress }),
        }),
      )
      .then(() => {
        if (!this.installed(model)) throw new Error('Voice installation could not be verified.');
        this.publish({ phase: 'ready', stage: null, progress: 100 });
      })
      .catch((error) => {
        const failure = controller.signal.aborted ? null : installFailure(error, this.value.stage);
        this.publish({
          phase: failure ? 'error' : 'cancelled',
          stage: null,
          lastFailure: failure,
          errorCode: failure?.code ?? null,
          error: failure ? 'Voice installation failed. Retry or save a diagnostic report.' : null,
        });
      })
      .finally(() => {
        this.task = null;
        this.controller = null;
        unlock();
      });
    return this.snapshot();
  }
  cancel() {
    this.controller?.abort(new Error('Voice installation cancelled.'));
    return this.snapshot();
  }
  async close() {
    this.cancel();
    await this.task;
  }
}
