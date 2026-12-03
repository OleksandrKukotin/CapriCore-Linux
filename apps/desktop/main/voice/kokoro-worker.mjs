// SPDX-License-Identifier: GPL-3.0-only
// Runs Kokoro inference off the main thread: onnxruntime-node's run() blocks
// the event loop for the whole synthesis, seconds per sentence on a laptop CPU.
import { parentPort, workerData } from 'node:worker_threads';
import ort from 'onnxruntime-node';

const { model, threads } = workerData;
let session;

try {
  session = await ort.InferenceSession.create(model, {
    executionProviders: ['cpu'],
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
    graphOptimizationLevel: 'all',
  });
  parentPort.postMessage({ type: 'ready', inputs: session.inputNames });
} catch {
  parentPort.postMessage({ type: 'failed' });
}

// Older exports name the token input "tokens", newer ones "input_ids".
const tokenInput = session?.inputNames.includes('input_ids') ? 'input_ids' : 'tokens';

parentPort.on('message', async ({ id, tokens, style, speed = 1 }) => {
  try {
    const ids = BigInt64Array.from([0, ...tokens, 0], BigInt);
    const outputs = await session.run({
      [tokenInput]: new ort.Tensor('int64', ids, [1, ids.length]),
      style: new ort.Tensor('float32', style, [1, style.length]),
      speed: new ort.Tensor('float32', Float32Array.of(speed), [1]),
    });
    const audio = Float32Array.from(outputs[session.outputNames[0]].data);
    parentPort.postMessage({ id, audio }, [audio.buffer]);
  } catch {
    parentPort.postMessage({ id, error: true });
  }
});
