// SPDX-License-Identifier: GPL-3.0-only
import {
  readModelDevices,
  saveModelDevices,
  voiceDevicePreference,
} from '../../../../packages/runtime/src/model-device-settings.mjs';
import {
  probeLanguageDevices,
  migrateLanguageDevice,
  probeVoiceDevices,
  resolveModelDevice,
} from '../../../../packages/runtime/src/hardware/model-devices.mjs';
import { probeHardware } from '../../../../packages/runtime/src/hardware/probe.mjs';
import { selectedVoiceModel, voiceRuntimes } from '../voice/voice-catalog-service.mjs';
import { installedBreezeTts } from '../../../../packages/installer/src/breeze-tts-install.mjs';
import { probeBreezeDevices } from '../voice/breeze-devices.mjs';
import { createHash } from 'node:crypto';

const basic = () => [
  { id: 'auto', name: 'Automatic', available: true },
  { id: 'cpu', name: 'CPU', available: true },
];
const normalize = (name) =>
  name
    .replace(/^(?:NVIDIA|AMD)\s+/i, '')
    .replace(/\((?:TM|R)\)|[®™]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
export class ModelDeviceService {
  constructor({
    root,
    ollama,
    config = {},
    hardware = probeHardware,
    languageProbe = probeLanguageDevices,
    voiceProbe = probeVoiceDevices,
    breezeProbe = (root) => probeBreezeDevices(installedBreezeTts(root)),
  }) {
    Object.assign(this, {
      root,
      ollama,
      config,
      hardware,
      languageProbe,
      voiceProbe,
      breezeProbe,
    });
  }
  current() {
    return readModelDevices(this.root, {
      language: this.config.acceleration === 'cpu' ? 'cpu' : 'auto',
    });
  }
  async refresh(language = 'en') {
    if (this.pending) {
      if (this.pendingLanguage === language) return this.pending;
      await this.pending;
    }
    this.pendingLanguage = language;
    this.pending = this.inspect(language).finally(() => {
      this.pending = null;
    });
    return this.pending;
  }
  async inspect(language) {
    // Device discovery is independent of voice readiness. Missing/incompatible
    // voice selections must not prevent choosing a language-model device.
    let model,
      runtimes = [];
    try {
      model = selectedVoiceModel(this.root, language);
      runtimes = voiceRuntimes(this.root, model).filter(({ backend }) => backend !== 'cpu');
    } catch {
      /* CPU/Automatic remain selectable; unsupported voice GPUs stay marked. */
    }
    const breeze = model?.backend === 'breeze-tts';
    const voiceProbes = breeze
      ? [Promise.resolve().then(() => this.breezeProbe(this.root))]
      : runtimes.map(({ python, env }) =>
          Promise.resolve().then(() => this.voiceProbe(this.root, python, { env })),
        );
    const inventories = await Promise.allSettled([
      Promise.resolve().then(() => this.languageProbe(this.ollama)),
      Promise.allSettled(voiceProbes).then((values) =>
        values.flatMap((value) => (value.status === 'fulfilled' ? value.value : [])),
      ),
      Promise.resolve().then(() => this.hardware()),
    ]);
    const [llm, voice, hardware] = inventories.map((result, index) =>
      result.status === 'fulfilled' ? result.value : index === 2 ? { gpus: [] } : [],
    );
    const complete = (devices, role) => [
      ...basic(),
      ...devices,
      ...(hardware.gpus ?? [])
        .filter(
          (gpu, index, list) =>
            !devices.some((device) => normalize(device.name) === normalize(gpu.name)) &&
            list.findIndex((row) => normalize(row.name) === normalize(gpu.name)) === index,
        )
        .map((gpu) => ({
          id: 'unavailable:' + createHash('sha256').update(gpu.name).digest('hex').slice(0, 16),
          name: gpu.name,
          available: false,
          reason:
            role === 'voice'
              ? 'This GPU is not available in the installed voice runtime.'
              : 'This GPU is not available in the installed language model runtime.',
        })),
    ];
    const current = this.current();
    return (this.value = {
      current: { ...current, voice: voiceDevicePreference(current.voice, model?.backend) },
      voiceModel: model?.id ?? null,
      options: {
        language: complete(migrateLanguageDevice(current.language, llm), 'language'),
        voice: complete(voice, 'voice'),
      },
    });
  }
  async validate(value, language = 'en') {
    if (!value || Object.keys(value).some((key) => !['language', 'voice'].includes(key)))
      throw Error('Invalid model device selection.');
    // Recheck at the moment of saving: hot-unplugged/stale choices cannot be committed.
    const catalog = await this.refresh(language);
    for (const role of ['language', 'voice']) {
      resolveModelDevice(value[role], catalog.options[role]);
    }
    return { language: value.language, voice: value.voice };
  }
  save(value) {
    return saveModelDevices(this.root, value);
  }
}
