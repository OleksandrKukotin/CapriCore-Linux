// SPDX-License-Identifier: GPL-3.0-only
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { calculate, CALCULATOR_SCHEMA } from './calculator.mjs';
import { desktopAction } from '../companion-tools/client.mjs';
export default {
  id: 'capri-calculator',
  name: 'Capri Calculator',
  register(api) {
    const source = api.source?.startsWith('file:')
        ? fileURLToPath(api.source)
        : (api.source ?? fileURLToPath(import.meta.url)),
      root = path.resolve(path.dirname(source), '../..');
    // Verification fixtures run without the desktop app and calculate in-process.
    // Only a fixture under .runtime may skip the desktop's Calculator skill check.
    const isolated = api.pluginConfig?.stateDirectory
      ? path.resolve(root, api.pluginConfig.stateDirectory)
      : null;
    if (isolated && !isolated.startsWith(path.join(root, '.runtime') + path.sep))
      throw new Error('Calculator test state must stay in .runtime');
    api.registerTool(
      {
        contextVersion: 2,
        create(ctx) {
          if (
            ctx.agentId !== 'capri' ||
            ctx.senderIsOwner !== true ||
            ctx.messageChannel !== 'webchat' ||
            ctx.sandboxed ||
            !ctx.sessionKey ||
            !ctx.sessionId
          )
            return null;
          return {
            name: 'calculator',
            label: 'Calculator',
            parameters: CALCULATOR_SCHEMA,
            description:
              'Exact calculator. Use it to verify numerical answers even without an explicit request: scientific expressions (sqrt, nthRoot, square, powers, log, ln, trig, factorial), programmer bit operations, physical-unit conversion and date arithmetic. Angles default to degrees. The returned result is authoritative; do not simulate it or invent an unsupported-function limit. Keep confirmations short, plain text and punctuation.',
            async execute(id, args, signal) {
              try {
                const callId = createHash('sha256')
                  .update(ctx.sessionKey + '\0' + ctx.sessionId + '\0' + id)
                  .digest('hex');
                const result = isolated
                  ? await calculate(args, { signal })
                  : await desktopAction(root, { tool: 'calculator', id: callId, args }, signal);
                ctx.assertInvocationCurrent?.();
                return {
                  content: [{ type: 'text', text: JSON.stringify(result) }],
                  details: result,
                };
              } catch (error) {
                const result = {
                  ok: false,
                  error: { code: 'calculation_failed', message: error.message },
                };
                return {
                  content: [{ type: 'text', text: JSON.stringify(result) }],
                  details: result,
                  isError: true,
                };
              }
            },
          };
        },
      },
      { name: 'calculator' },
    );
  },
};
