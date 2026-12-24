/**
 * Lists published documents of earlier seasons, so that uploads copied from them are refused. Takes about
 * a second per page.
 * Usage: node tools/fingerprint-past-documents.ts <folder of PDFs> > config/past-documents.json
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { fingerprint, type PastDocument } from "../src/lib/checks/past-documents.ts";
import { readPdf } from "../src/lib/checks/read-pdf.ts";
import { redactInWorker } from "../src/lib/redaction/redact-in-worker.ts";

const PARALLEL = 3;

const [folder] = process.argv.slice(2);
if (!folder) {
  console.error("Usage: node tools/fingerprint-past-documents.ts <folder of PDFs>");
  process.exit(1);
}

/** Turns "2021/report/finals-c-report-redacted.pdf" into "2021 report finals-c". */
function readableName(file: string): string {
  const name = path.basename(file).replace(/\.pdf$|[-_ ](report|presentation|redacted)/gi, "");
  return [...path.dirname(file).split(path.sep), name].join(" ");
}

/** Goes through redaction like an upload does, so that both contain the same text. */
async function describe(file: string): Promise<PastDocument | null> {
  const { data } = await redactInWorker(await readFile(path.join(folder, file)), []);
  const document = fingerprint(readableName(file), (await readPdf(data)).pages);
  console.error(document ? `Done: ${file}` : `Skipped, too little text: ${file}`);
  return document;
}

const files = (await readdir(folder, { recursive: true })).filter((file) => /\.pdf$/i.test(file));
const waiting = files.sort().map((file, index) => ({ file, index }));
const documents: (PastDocument | null)[] = [];
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      documents[next.index] = await describe(next.file);
    }
  }),
);
const lines = documents.filter(Boolean).map((document) => JSON.stringify(document));
console.log(`[\n${lines.join(",\n")}\n]`);
