import { runInWorker } from "../run-in-worker.ts";
import type { DocumentCheck, DocumentRequirement } from "../types.ts";
import { downloadModel } from "./model.ts";

const TIMEOUT_MS = 8 * 60_000;
const SCRIPT = {
  environmentVariable: "CHECK_WORKER",
  developmentPath: "src/lib/checks/worker.ts",
  lowPriority: true,
};

export interface CheckRequest {
  pdf: Uint8Array;
  requirement: DocumentRequirement;
  clientNames: string[];
  modelPath: string;
}

const NOT_INSTALLED: DocumentCheck = {
  verdict: "ok",
  reason: "Not checked: this copy has no model.",
  names: [],
};
const FAILED: DocumentCheck = {
  verdict: "unsure",
  reason: "The file check did not finish.",
  names: [],
};

/**
 * Judges a document with the local model in a separate process, which frees the model's memory afterwards
 * and never receives the storage key. A check that fails is unsure, so it cannot lock a team out.
 */
export async function checkInWorker(
  pdf: Buffer,
  requirement: DocumentRequirement,
  clientNames: string[],
): Promise<DocumentCheck> {
  const isProduction = process.env.NODE_ENV === "production";
  const modelPath = isProduction ? await downloadModel() : process.env.CHECK_MODEL;
  if (!modelPath) return isProduction ? FAILED : NOT_INSTALLED;
  const request: CheckRequest = { pdf, requirement, clientNames, modelPath };
  return (await runInWorker<CheckRequest, DocumentCheck>(SCRIPT, request, TIMEOUT_MS)) ?? FAILED;
}
