import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { root } from '../../packages/runtime/src/index.mjs';
import {
  calculate,
  CALCULATOR_SCHEMA,
  validateCalculation,
} from '../../plugins/calculator/calculator.mjs';
import plugin from '../../plugins/calculator/index.mjs';

test('calculator arguments are bounded and Windows app fields are gone', () => {
  for (const command of [
    null,
    [],
    { expression: '1+2;shutdown' },
    { expression: '' },
    { action: 'calculate', expression: '1+2' },
    { app: 'calculator', expression: '1+2' },
    { expression: '1+2', showWindow: true },
    { mode: 'convert', expression: '1+2' },
    { mode: 'shell', expression: '1+2' },
  ])
    assert.throws(() => validateCalculation(command));
  assert.deepEqual(validateCalculation({ expression: '-17.5 * 4' }), {
    expression: '-17.5 * 4',
    mode: 'scientific',
  });
  const input = { mode: 'convert', value: '100', fromUnit: 'degC', toUnit: 'degF' },
    original = structuredClone(input);
  assert.deepEqual(validateCalculation(input), input);
  assert.deepEqual(input, original, 'Validation must not mutate the incoming call.');
  assert.equal(CALCULATOR_SCHEMA.additionalProperties, false);
  for (const key of ['action', 'app', 'showWindow'])
    assert.equal(Object.hasOwn(CALCULATOR_SCHEMA.properties, key), false);
});

test('calculations are exact and run in a bounded worker', async () => {
  const scientific = await calculate({ expression: '3^4 + 6! - sqrt(949)' }, { root });
  assert.equal(scientific.ok, true);
  assert.equal(scientific.displayResult, '770.1941563985013');
  assert.equal(scientific.result, '770.19415639850127395963027903809915957741222136939');
  assert.equal(Object.hasOwn(scientific, 'nativeInput'), false);
  assert.equal((await calculate({ expression: '424-55**4' })).result, '-9.150201e+6');
  assert.equal((await calculate({ expression: 'gcd(12, 20)' })).result, '4');
  const command = { expression: '134^4 - sqrt(14) + ln(cos(24))' };
  const degrees = await calculate(command),
    radians = await calculate({ ...command, angleUnit: 'rad' });
  assert.equal(degrees.displayResult, '3.224179321679205e+8');
  assert.notEqual(radians.result, degrees.result);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(async () => calculate(command, { signal: controller.signal }), {
    name: 'AbortError',
  });
});

test('the plugin offers one owner-only calculator tool', async () => {
  const tools = [];
  plugin.register({
    source: pathToFileURL(path.join(root, 'plugins/calculator/index.mjs')).href,
    pluginConfig: { stateDirectory: '.runtime/calculator-fixture' },
    registerTool: (factory, options) => tools.push([factory, options]),
  });
  assert.equal(plugin.id, 'capri-calculator');
  for (const stateDirectory of ['data/calculator', '../outside', '.runtime-other/x'])
    assert.throws(
      () =>
        plugin.register({
          source: pathToFileURL(path.join(root, 'plugins/calculator/index.mjs')).href,
          pluginConfig: { stateDirectory },
          registerTool: () => assert.fail('An unconfined fixture must not register a tool'),
        }),
      /must stay in \.runtime/,
    );
  assert.equal(tools.length, 1);
  const [factory, options] = tools[0];
  assert.deepEqual(options, { name: 'calculator' });
  const owner = {
    agentId: 'capri',
    senderIsOwner: true,
    messageChannel: 'webchat',
    sessionKey: 'session',
    sessionId: 'id',
  };
  for (const change of [
    { agentId: 'other' },
    { senderIsOwner: false },
    { messageChannel: 'discord' },
    { sandboxed: true },
    { sessionKey: '' },
  ])
    assert.equal(factory.create({ ...owner, ...change }), null);
  const tool = factory.create(owner);
  assert.equal(tool.name, 'calculator');
  assert.doesNotMatch(tool.description, /Windows|Notepad/);
  const reply = await tool.execute('call', { expression: '2^10' });
  assert.equal(reply.details.result, '1024');
  const failed = await tool.execute('bad', { expression: 'rm -rf' });
  assert.equal(failed.isError, true);
  assert.equal(failed.details.error.code, 'calculation_failed');
});
