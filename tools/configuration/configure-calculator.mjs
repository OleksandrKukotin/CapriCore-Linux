import { readFileSync, copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { root, runtime, settings } from '../../packages/runtime/src/index.mjs';
import { writeJsonAtomic } from '../../apps/desktop/main/app/storage.mjs';
const rt = runtime(),
  config = JSON.parse(readFileSync(rt.configPath, 'utf8'));
const backups = path.join(root, 'data/config-backups');
mkdirSync(backups, { recursive: true });
copyFileSync(
  rt.configPath,
  path.join(backups, `calculator-${new Date().toISOString().replaceAll(':', '-')}.json`),
);
config.plugins ??= {};
config.plugins.load ??= {};
config.plugins.load.paths ??= [];
const plugin = path.join(root, 'plugins/calculator');
if (!config.plugins.load.paths.includes(plugin)) config.plugins.load.paths.push(plugin);
config.plugins.entries ??= {};
config.plugins.entries['capri-calculator'] = { enabled: true, config: {} };
if (Array.isArray(config.plugins.allow) && !config.plugins.allow.includes('capri-calculator'))
  config.plugins.allow.push('capri-calculator');
const agent = config.agents.entries[settings.agentId];
agent.tools ??= {};
agent.tools.alsoAllow = [...new Set([...(agent.tools.alsoAllow ?? []), 'calculator'])];
if (Array.isArray(config.tools?.allow) && !config.tools.allow.includes('calculator'))
  config.tools.allow.push('calculator');
writeJsonAtomic(rt.configPath, config);
console.log('Calculator tool configured; enable the Calculator skill in Settings → Skills.');
