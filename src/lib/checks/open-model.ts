import { availableParallelism } from "node:os";

import {
  getLlama,
  LlamaLogLevel,
  resolveChatWrapper,
  type ChatWrapper,
  type Llama,
  type LlamaContextSequence,
} from "node-llama-cpp";

/** Holds the largest sample, both questions and the answer. */
const CONTEXT_TOKENS = 4608;
const BATCH_TOKENS = 512;
const MAX_THREADS = 4;

export interface OpenModel {
  llama: Llama;
  sequence: LlamaContextSequence;
  chatWrapper: ChatWrapper;
}

export async function openModel(modelPath: string): Promise<OpenModel> {
  const threads = Math.min(MAX_THREADS, availableParallelism());
  const llama = await getLlama({
    gpu: false,
    build: "never",
    skipDownload: true,
    logLevel: LlamaLogLevel.error,
    maxThreads: threads,
  });
  const model = await llama.loadModel({ modelPath, gpuLayers: 0 });
  const context = await model.createContext({
    contextSize: CONTEXT_TOKENS,
    batchSize: BATCH_TOKENS,
    sequences: 1,
    threads,
  });
  // Thinking first would multiply the time per document.
  const chatWrapper = resolveChatWrapper(model, {
    customWrapperSettings: { gemma4: { reasoning: false } },
  });
  return { llama, sequence: context.getSequence(), chatWrapper };
}
