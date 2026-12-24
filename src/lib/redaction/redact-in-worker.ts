import { RedactionError } from "../errors.ts";
import { runInWorker } from "../run-in-worker.ts";
import type { EditedFile, Edits } from "./edit.ts";
import type { PageFile } from "./page-file.ts";
import type { OnPage, RedactedFile } from "./pdf.ts";

/** Reading pictures takes about a second per page. */
const TIMEOUT_MS = 10 * 60_000;
const EDIT_TIMEOUT_MS = 2 * 60_000;
const SCRIPT = {
  environmentVariable: "REDACTION_WORKER",
  developmentPath: "src/lib/redaction/worker.ts",
};

export type WorkerRequest =
  { input: Uint8Array; terms: string[] } | { file: PageFile; edits: Edits };

export type WorkerResponse<Result = RedactedFile | EditedFile> =
  { result: Result } | { problem: string };

export interface RedactionOptions {
  onPage?: OnPage;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Redacts a PDF in a separate process, so that parsing an untrusted file can neither block the site nor
 * happen in the process that holds the storage key.
 */
export function redactInWorker(
  input: Buffer,
  terms: string[],
  { onPage, timeoutMs = TIMEOUT_MS, signal }: RedactionOptions = {},
): Promise<RedactedFile> {
  return run<RedactedFile>({ input, terms }, { onPage, timeoutMs, signal });
}

/** Blacks out more of a file that was already redacted. */
export function editInWorker(file: PageFile, edits: Edits): Promise<EditedFile> {
  return run<EditedFile>({ file, edits }, { timeoutMs: EDIT_TIMEOUT_MS });
}

async function run<Result extends PageFile>(
  request: WorkerRequest,
  { onPage, timeoutMs = TIMEOUT_MS, signal }: RedactionOptions,
): Promise<Result> {
  signal?.throwIfAborted();
  const response = await runInWorker<WorkerRequest, WorkerResponse<Result>>(
    SCRIPT,
    request,
    timeoutMs,
    {
      environment: process.env.OCR_MODELS ? { OCR_MODELS: process.env.OCR_MODELS } : {},
      onProgress: (page, pageCount) => onPage?.(page, pageCount),
      signal,
    },
  );
  signal?.throwIfAborted();
  if (!response) {
    throw new RedactionError("This PDF could not be processed. It may be damaged or too complex.");
  }
  if ("problem" in response) throw new RedactionError(response.problem);
  return { ...response.result, data: Buffer.from(response.result.data) };
}
