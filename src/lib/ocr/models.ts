import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { fetchVerified, type ModelSource } from "../model-file.ts";

const HOST = "https://huggingface.co/PaddlePaddle";
const DETECTOR = `${HOST}/PP-OCRv6_tiny_det_onnx/resolve/2ba1506c0380b8f0b03dd142459aac66d4421f6c`;
const RECOGNIZER = `${HOST}/PP-OCRv6_tiny_rec_onnx/resolve/2612ab37152ae0a677521bae4e1e3d4fb4cf7c30`;

/** PP-OCRv6 tiny, Apache 2.0, 6 MB. */
const FILES: Record<string, ModelSource> = {
  "detector.onnx": {
    url: `${DETECTOR}/inference.onnx`,
    sha256: "193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8",
  },
  "recognizer.onnx": {
    url: `${RECOGNIZER}/inference.onnx`,
    sha256: "9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6",
  },
  "recognizer.yml": {
    url: `${RECOGNIZER}/inference.yml`,
    sha256: "66170210bad538e83fff3c4a3867e547d6bf20b50d64b20347c4b913f3034ea1",
  },
};

/** Where development keeps the models. The image has its own copy, because redaction must never go without. */
export const DEVELOPMENT_MODELS = "node_modules/.cache/ocr-models";

export async function fetchModels(directory: string): Promise<string> {
  await mkdir(directory, { recursive: true });
  for (const [name, source] of Object.entries(FILES)) {
    const target = path.join(directory, name);
    if (!existsSync(target)) await fetchVerified(source, target);
  }
  return directory;
}
