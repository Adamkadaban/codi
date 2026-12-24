import { isUserFacing } from "../errors.ts";
import { DEVELOPMENT_MODELS, fetchModels } from "../ocr/models.ts";
import { TextReader } from "../ocr/reader.ts";
import { serveOnce } from "../run-in-worker.ts";
import { editPages } from "./edit.ts";
import { redactPdf } from "./pdf.ts";
import type { WorkerRequest, WorkerResponse } from "./redact-in-worker.ts";

serveOnce(async (request: WorkerRequest, report): Promise<WorkerResponse> => {
  try {
    if ("file" in request) {
      const { data, layout } = request.file;
      return { result: await editPages({ data: Buffer.from(data), layout }, request.edits) };
    }
    const models = process.env.OCR_MODELS ?? (await fetchModels(DEVELOPMENT_MODELS));
    const reader = await TextReader.open(models);
    return { result: await redactPdf(Buffer.from(request.input), request.terms, reader, report) };
  } catch (error) {
    if (isUserFacing(error)) return { problem: error.message };
    console.error("Redaction failed:", error instanceof Error ? error.stack : "unknown");
    return { problem: "This PDF could not be processed." };
  }
});
