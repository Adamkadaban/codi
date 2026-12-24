import { tmpdir } from "node:os";
import path from "node:path";

import { fetchVerified, type ModelSource } from "../model-file.ts";

/** Gemma 4 E2B, 4-bit, Apache 2.0, 3.3 GB. The hash is part of the measured image, so the host is not trusted. */
const MODEL: ModelSource = {
  url: "https://huggingface.co/google/gemma-4-E2B-it-qat-q4_0-gguf/resolve/675cff42a74c774d6cb76f76d8eacb49b48c9b93/gemma-4-E2B_q4_0-it.gguf",
  sha256: "fa401b55b07ee70a54c6dae3903c783a6e65064312529ea57175cb5f8dec6634",
};

let download: Promise<string | null> | null = null;

/** Fetches the model once, on the first check, so that visits without an upload stay cheap. */
export function downloadModel(): Promise<string | null> {
  download ??= fetchVerified(MODEL, path.join(tmpdir(), "check-model.gguf")).catch((error) => {
    console.error("Model download failed:", error instanceof Error ? error.message : "unknown");
    download = null;
    return null;
  });
  return download;
}
