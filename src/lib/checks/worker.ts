import { readFile } from "node:fs/promises";
import path from "node:path";

import { serveOnce } from "../run-in-worker.ts";
import type { DocumentCheck } from "../types.ts";
import type { CheckRequest } from "./check-in-worker.ts";
import { readDocument } from "./document-check.ts";
import { leftoverNames } from "./leftover-names.ts";
import { openModel } from "./open-model.ts";
import { findCopied, type PastDocument } from "./past-documents.ts";
import { readPdf } from "./read-pdf.ts";
import { judge, readingProblem, type Slot } from "./verdict.ts";

async function loadPastDocuments(): Promise<PastDocument[]> {
  const file = path.join(process.cwd(), "config", "past-documents.json");
  return JSON.parse(await readFile(file, "utf8")) as PastDocument[];
}

serveOnce(async (request: CheckRequest): Promise<DocumentCheck> => {
  const facts = await readPdf(request.pdf);
  const problem = readingProblem(facts.pages.join("\n"));
  if (problem) return { verdict: "unsure", reason: problem, names: [] };

  const original = findCopied(facts.pages, await loadPastDocuments());
  if (original) {
    const reason = `Most of this text is from a document that is already public: ${original}.`;
    return { verdict: "wrong", reason, names: [] };
  }

  const [name, ...aliases] = request.clientNames;
  const client = name ? { name, aliases } : null;
  const { llama, sequence, chatWrapper } = await openModel(request.modelPath);
  const reading = await readDocument(llama, sequence, chatWrapper, facts.pages);
  const judgment = judge(facts, request.requirement.type as Slot, client, reading);
  const isReplaced = judgment.verdict === "wrong";
  return {
    ...judgment,
    names: isReplaced ? [] : leftoverNames(facts.pages, client, reading.names),
  };
});
