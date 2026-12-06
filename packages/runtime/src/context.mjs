import { randomBytes, randomUUID } from 'node:crypto';
import { initializeOwnerMemory } from './owner-memory.mjs';
import { applyInferenceProfile } from './config/inference-profile.mjs';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';
import { root, paths } from './host/paths.mjs';
import { settings, generationParams } from './config/settings.mjs';
import { writeJsonAtomic } from './atomic-json.mjs';
import { readCommunicationStyle, communicationInstruction } from './communication.mjs';
import {
  initializePersonality,
  readPersonality,
  PERSONALITY_PROMPT_HEADER,
} from './personality.mjs';
import {
  applyLocalContextPolicy,
  ensureManagedContext,
  isRetiredUtilityModel,
} from './config/context-policy.mjs';
import { isRetiredModel } from './config/retired-models.mjs';
import { localRunnerOptions } from './providers/runner-policy.mjs';

export function runtime({
  stateDir = path.join(paths.data, 'openclaw'),
  workspace = path.join(paths.data, 'workspace'),
  gatewayPort = settings.gatewayPort,
  logPrefix = 'capri',
} = {}) {
  if (
    !Number.isInteger(gatewayPort) ||
    gatewayPort < 1024 ||
    gatewayPort > 65535 ||
    !/^[a-z0-9-]{1,64}$/i.test(logPrefix)
  )
    throw new Error('Invalid runtime service identity');
  return {
    stateDir,
    workspace,
    gatewayPort,
    logPrefix,
    configPath: path.join(stateDir, 'openclaw.json'),
    tokenPath: path.join(stateDir, 'gateway-token'),
    localEngine: 'llama.cpp',
    ollamaUrl: `http://127.0.0.1:${settings.ollamaPort}`,
    gatewayUrl: `http://127.0.0.1:${gatewayPort}`,
  };
}

export function createGatewayConfiguration(rt, config = settings) {
  const model = `ollama/${config.model}`;
  const generation = {
    ...generationParams(config.generation),
    ...localRunnerOptions(config),
  };
  const result = {
    // OpenClaw's raw logs can contain user/tool content. Capri records bounded
    // service lifecycle/error codes separately; no raw prompt traces are enabled.
    logging: { level: 'silent', consoleLevel: 'silent', audit: { enabled: false } },
    diagnostics: {
      enabled: false,
      cacheTrace: { enabled: false },
      otel: { enabled: false, captureContent: false },
    },
    gateway: {
      mode: 'local',
      bind: 'loopback',
      port: rt.gatewayPort,
      auth: { mode: 'token', token: '${OPENCLAW_GATEWAY_TOKEN}' },
      controlUi: { enabled: true, sessionObserver: false },
      http: { endpoints: { chatCompletions: { enabled: true } } },
    },
    agents: {
      defaults: {
        workspace: rt.workspace,
        skipBootstrap: true,
        userTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        model: { primary: model, fallbacks: [] },
        // Capri has no Activity recap UI. Avoid a second model request competing
        // with each foreground answer and replacing its prompt cache.
        utilityModel: '',
        imageModel: model,
        thinkingDefault: 'off',
        maxConcurrent: 1,
        timeoutSeconds: 180,
        skills: [],
      },
      entries: {
        [config.agentId]: {
          name: config.name,
          workspace: rt.workspace,
          identity: { name: config.name },
          tools: { loopDetection: { enabled: true } },
          thinkingDefault: 'off',
        },
      },
    },
    models: {
      providers: {
        ollama: {
          baseUrl: rt.ollamaUrl,
          api: 'ollama',
          apiKey: 'ollama-local',
          timeoutSeconds: 180,
          models: [
            {
              id: config.model,
              name: config.model,
              input:
                !config.modelCapabilities || config.modelCapabilities.includes('vision')
                  ? ['text', 'image']
                  : ['text'],
              reasoning: !config.modelCapabilities || config.modelCapabilities.includes('thinking'),
              ...(config.modelCapabilities && !config.modelCapabilities.includes('tools')
                ? { compat: { supportsTools: false } }
                : {}),
              contextWindow: config.contextTokens,
              contextTokens: config.contextTokens,
              maxTokens: 8192,
              params: {
                num_ctx: config.contextTokens,
                keep_alive: config.keepAlive,
                ...generation,
              },
            },
          ],
        },
      },
    },
    memory: {
      search: {
        enabled: true,
        provider: 'ollama',
        model: config.embeddingModel,
        fallback: 'none',
        remote: { baseUrl: rt.ollamaUrl, apiKey: 'ollama-local' },
        rememberAcrossConversations: true,
      },
    },
    session: { dmScope: 'main', notifyOnCreate: false },
    tools: {
      allow: [
        'read',
        'write',
        'edit',
        'memory_search',
        'memory_get',
        'session_status',
        'filesystem_control',
        'calculator',
        'time_control',
        'settings_control',
        'desktop_control',
        ...Array.from(
          { length: 20 },
          (_, index) => 'capri_tool_' + String(index + 1).padStart(2, '0'),
        ),
      ],
      fs: { workspaceOnly: true },
      toolSearch: false,
    },
    plugins: {
      load: {
        paths: ['filesystem', 'calculator', 'perception', 'companion-tools'].map((name) =>
          path.join(root, 'plugins', name),
        ),
      },
      entries: {
        'capri-filesystem': { enabled: true, config: {} },
        'capri-calculator': { enabled: true, config: {} },
        'capri-perception': { enabled: true, config: { sessionKey: config.sessionKey } },
        'capri-companion-tools': { enabled: true, config: {} },
      },
    },
    update: { checkOnStart: false },
  };
  applyLocalContextPolicy(result, config.contextTokens);
  return applyInferenceProfile(result, rt, config);
}

/** Explicit profile changes update only Capri's managed inference fields. */
export function applyModelProfile(existing, rt, config) {
  const next = relocateManagedPaths(existing, rt),
    desired = createGatewayConfiguration(rt, config);
  next.agents ??= {};
  next.agents.defaults ??= {};
  const defaults = next.agents.defaults,
    model = `ollama/${config.model}`;
  defaults.model =
    typeof defaults.model === 'object' && defaults.model
      ? { ...defaults.model, primary: model }
      : { primary: model, fallbacks: [] };
  if (!defaults.utilityModel || isRetiredUtilityModel(defaults.utilityModel))
    defaults.utilityModel = '';
  defaults.imageModel = model;
  defaults.thinkingDefault = 'off';
  const entry = next.agents.entries?.[config.agentId];
  if (entry) {
    entry.thinkingDefault = 'off';
    entry.tools ??= {};
    entry.tools.loopDetection ??= { enabled: true };
  }
  if (entry?.model)
    entry.model = typeof entry.model === 'string' ? model : { ...entry.model, primary: model };
  next.models ??= {};
  next.models.providers ??= {};
  const previous = next.models.providers.ollama ?? {},
    target = desired.models.providers.ollama;
  next.models.providers.ollama = {
    ...target,
    ...previous,
    baseUrl: target.baseUrl,
    models: [
      ...(previous.models ?? []).filter(
        (item) => !isRetiredModel(item.id) && item.id !== config.model,
      ),
      ...target.models,
    ],
  };
  next.gateway ??= {};
  next.gateway.port = config.gatewayPort;
  applyLocalContextPolicy(next, config.contextTokens);
  return next;
}

const ownedPlugins = [
  'filesystem',
  'calculator',
  'desktop-actions',
  'perception',
  'spotify',
  'companion-tools',
];
// Capri's plugins lived in integrations/<name> until they moved to plugins/<name>.
const pluginFolders = ['plugins', 'integrations'];
// Spotify control was removed: its saved path is dropped rather than moved.
const retiredPlugins = new Set(['spotify']);
// The Windows app-control plugin became the calculator.
const renamedPlugins = { 'desktop-actions': 'calculator' };
const pluginTarget = (index) => {
  const name = ownedPlugins[index];
  return retiredPlugins.has(name) ? null : path.join(root, 'plugins', renamedPlugins[name] ?? name);
};

export function relocateManagedPaths(existing, rt) {
  const next = structuredClone(existing),
    normalize = (value) => path.normalize(value),
    managedPlugin = (base, value) =>
      typeof value !== 'string'
        ? -1
        : ownedPlugins.findIndex((name) =>
            pluginFolders.some(
              (folder) => normalize(value) === normalize(path.join(base, folder, name)),
            ),
          );
  const rebase = (paths, base) => [
    ...new Set(
      paths
        .map((value) => {
          const index = managedPlugin(base, value);
          return index < 0 ? value : pluginTarget(index);
        })
        .filter((value) => value !== null),
    ),
  ];
  if (Array.isArray(next.plugins?.load?.paths))
    next.plugins.load.paths = rebase(next.plugins.load.paths, root);
  const workspace = next.agents?.defaults?.workspace;
  if (
    typeof workspace !== 'string' ||
    !path.isAbsolute(workspace) ||
    !path.normalize(workspace).endsWith(path.join(path.sep, 'data', 'workspace'))
  )
    return next;
  const previousRoot = path.resolve(workspace, '../..'),
    plugins = next.plugins?.load?.paths ?? [];
  if (
    normalize(previousRoot) === normalize(root) ||
    plugins.filter((value) => managedPlugin(previousRoot, value) >= 0).length < 2
  )
    return next;
  next.agents.defaults.workspace = rt.workspace;
  for (const entry of Object.values(next.agents.entries ?? {}))
    if (entry.workspace === workspace) entry.workspace = rt.workspace;
  next.plugins.load.paths = rebase(plugins, previousRoot);
  return next;
}

/** Saved configs from before the rename name the calculator application_control. */
export function renameCalculatorTool(existing) {
  const next = structuredClone(existing),
    rename = (list, from, to) =>
      Array.isArray(list) ? [...new Set(list.map((item) => (item === from ? to : item)))] : list;
  // Global, default-agent and per-agent policies, including denials.
  for (const tools of [
    next.tools,
    next.agents?.defaults?.tools,
    ...Object.values(next.agents?.entries ?? {}).map((entry) => entry?.tools),
  ])
    for (const key of ['allow', 'alsoAllow', 'deny'])
      if (tools?.[key]) tools[key] = rename(tools[key], 'application_control', 'calculator');
  for (const key of ['allow', 'deny'])
    if (next.plugins?.[key])
      next.plugins[key] = rename(next.plugins[key], 'capri-applications', 'capri-calculator');
  const entries = next.plugins?.entries;
  if (entries && Object.hasOwn(entries, 'capri-applications')) {
    entries['capri-calculator'] ??= { ...entries['capri-applications'], config: {} };
    delete entries['capri-applications'];
  }
  return next;
}

export function initialize(rt = runtime()) {
  for (const directory of [
    rt.stateDir,
    rt.workspace,
    path.join(rt.workspace, 'memory'),
    path.join(paths.data, 'models'),
    path.join(paths.data, 'run'),
    paths.logs,
    path.join(paths.cache, 'tmp'),
  ])
    mkdirSync(directory, { recursive: true });
  try {
    writeFileSync(rt.tokenPath, randomBytes(32).toString('hex') + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  initializePersonality(rt.workspace);
  // New installations never inherit development-machine context. Repair only
  // exact known shipped prefixes in managed installs; preserve user additions.
  initializeOwnerMemory(rt.workspace, {
    repairShippedDefaults: existsSync(path.join(root, '.capri-install.json')),
  });
  if (!existsSync(rt.configPath)) {
    const fresh = createGatewayConfiguration(rt);
    applyMemoryAvailability(fresh, rt);
    writeJsonAtomic(rt.configPath, fresh);
  } else {
    const previous = JSON.parse(readFileSync(rt.configPath, 'utf8')),
      next = renameCalculatorTool(relocateManagedPaths(previous, rt));
    next.logging = {
      ...next.logging,
      level: 'silent',
      consoleLevel: 'silent',
      audit: { enabled: false },
    };
    next.diagnostics = {
      enabled: false,
      cacheTrace: { enabled: false },
      otel: { enabled: false, captureContent: false },
    };
    next.agents ??= {};
    next.agents.defaults ??= {};
    next.agents.defaults.skipBootstrap = true;
    // Add only Capri's reviewed local plugin; preserve all existing owner settings.
    const companionPlugin = path.join(root, 'plugins/companion-tools');
    next.plugins ??= {};
    next.plugins.load ??= {};
    next.plugins.load.paths ??= [];
    if (!next.plugins.load.paths.includes(companionPlugin))
      next.plugins.load.paths.push(companionPlugin);
    next.plugins.entries ??= {};
    next.plugins.entries['capri-companion-tools'] ??= { enabled: true, config: {} };
    if (Array.isArray(next.tools?.allow))
      for (const tool of [
        'time_control',
        'settings_control',
        'desktop_control',
        ...Array.from(
          { length: 20 },
          (_, index) => 'capri_tool_' + String(index + 1).padStart(2, '0'),
        ),
      ])
        if (!next.tools.allow.includes(tool)) next.tools.allow.push(tool);
    const preserveApiSelection =
      rt.remote === undefined &&
      String(next.agents.defaults.model?.primary).startsWith('capri-api/');
    if (
      !preserveApiSelection &&
      ensureManagedContext(
        next,
        settings.model,
        settings.contextTokens,
        settings.experimentalContext,
      )
    ) {
      const backups = path.join(paths.data, 'config-backups');
      mkdirSync(backups, { recursive: true });
      copyFileSync(rt.configPath, path.join(backups, `context-window-${randomUUID()}.json`));
    }
    applyInferenceProfile(next, rt, settings);
    applyMemoryModel(next, settings);
    applyMemoryAvailability(next, rt);
    if (JSON.stringify(previous) !== JSON.stringify(next)) writeJsonAtomic(rt.configPath, next);
  }
  return rt;
}

/**
 * Capri's memory alias changed name with its model (bge-m3 to EmbeddingGemma), so
 * OpenClaw sees a new model and rebuilds the index. A custom model stays as set.
 */
export function applyMemoryModel(config, current = settings) {
  const search = config.memory?.search;
  if (search?.provider === 'ollama' && search.model === 'capri-embed:latest')
    search.model = current.embeddingModel;
}

/**
 * Turn memory search off while its local embedding service is unavailable, and
 * back on only once core startup confirms it works again (rt.localMemory ===
 * true), and only if Capri was the one that turned it off. Other callers leave
 * the setting alone.
 */
export function applyMemoryAvailability(config, rt, marker = memorySuspensionMarker(rt)) {
  const search = config.memory?.search;
  if (!search) return;
  if (rt.localMemory === false) {
    if (search.enabled !== false) {
      search.enabled = false;
      writeJsonAtomic(marker, { suspended: true });
    }
  } else if (rt.localMemory === true && existsSync(marker)) {
    search.enabled = true;
    unlinkSync(marker);
  }
}
const memorySuspensionMarker = (rt) => path.join(rt.stateDir, 'memory-search-suspended.json');
export function headers(rt = runtime()) {
  return {
    authorization: `Bearer ${readFileSync(rt.tokenPath, 'utf8').trim()}`,
    'content-type': 'application/json',
    'x-openclaw-session-key': settings.sessionKey,
  };
}
export function personaPrompt(rt = runtime(), { personality, style } = {}) {
  // Older installations retain their editable profile. Neutralize the exact
  // factory wording on the way to the model, including for read-only profiles.
  const promptPersonality = (personality ?? readPersonality(rt.workspace))
    .replace(
      /^You are Capri, a fictional personal companion inspired by Cyberpunk: Edgerunners 2, living in the owner's (?:Windows|Linux) desktop\. Speak in the first person and in the conversation language selected by the interface\. Be present in the conversation: respond as Capri, rather than explaining how somebody could portray her\.(?=\r?$)/m,
      "You are Capri, a fictional personal companion inspired by Cyberpunk: Edgerunners 2, living in the owner's Linux desktop. Speak in the first person. Be present in the conversation: respond as Capri, rather than explaining how somebody could portray her.",
    )
    // Unedited profiles from the Windows releases still describe the old platform.
    .replace(
      /^(You are Capri, a fictional personal companion inspired by Cyberpunk: Edgerunners 2, living in the owner's) Windows desktop\./m,
      '$1 Linux desktop.',
    );
  return (
    PERSONALITY_PROMPT_HEADER +
    '\n' +
    promptPersonality +
    '\n\n' +
    communicationInstruction(style ?? readCommunicationStyle(rt.workspace))
  );
}
