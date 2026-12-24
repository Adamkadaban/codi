import { InvalidUploadError } from "../errors.ts";
import type { Edits } from "../redaction/edit.ts";
import { MAX_TERMS, MAX_TERM_LENGTH, MIN_TERM_LENGTH, parseTerms } from "../redaction/sensitive.ts";
import type { SubmissionInput } from "../submissions/service.ts";
import type { CompetitionConfig, PortalCredentials, SlotId } from "../types.ts";

export const MAX_FILE_BYTES = 40 * 1024 * 1024;

const PDF_MAGIC = "%PDF";

export async function readSubmissionForm(
  form: FormData,
  competition: CompetitionConfig,
): Promise<SubmissionInput> {
  const uploads: SubmissionInput["uploads"] = {};
  for (const { stage, type, source } of competition.documents) {
    const slot: SlotId = `${stage}-${type}`;
    const file = form.get(slot);
    if (source === "upload" && file instanceof File && file.size > 0) {
      uploads[slot] = await readUpload(file);
    }
  }
  return {
    credentials: readCredentials(form.get("username"), form.get("password")),
    uploads,
    terms: parseTerms(String(form.get("terms") ?? "")),
  };
}

export function readCredentials(username: unknown, password: unknown): PortalCredentials {
  if (typeof username !== "string" || typeof password !== "string") {
    throw new InvalidUploadError("Enter your CPTC portal username and password.");
  }
  if (!username.trim() || !password) {
    throw new InvalidUploadError("Enter your CPTC portal username and password.");
  }
  return { username: username.trim(), password };
}

/** Reads the one file that replaces another in a draft. `hash` names the version the team was looking at. */
export async function readReplacement(form: FormData): Promise<{ pdf: Buffer; hash: string }> {
  const file = form.get("file");
  const hash = form.get("hash");
  if (typeof hash !== "string") throw new InvalidUploadError("Expected `hash`.");
  if (!(file instanceof File) || file.size === 0) throw new InvalidUploadError("Choose a PDF.");
  return { pdf: await readUpload(file), hash };
}

const MAX_AREAS = 1000;

/** Reads what to black out in one version of a file, which `hash` names. */
export function readEdits(body: unknown): { hash: string; edits: Edits } {
  const { hash, areas, terms } = (body ?? {}) as Record<string, unknown>;
  if (typeof hash !== "string" || !Array.isArray(areas) || !Array.isArray(terms)) {
    throw new InvalidUploadError("Expected `hash`, `areas` and `terms`.");
  }
  if (areas.length > MAX_AREAS || terms.length > MAX_TERMS) {
    throw new InvalidUploadError("Too many redactions in one request.");
  }
  return { hash, edits: { areas: areas.map(readArea), terms: terms.map(readTerm) } };
}

/** Takes a term as it is, because splitting it at a comma would black out more than the team was shown. */
function readTerm(value: unknown): string {
  const term = typeof value === "string" ? value.trim() : "";
  if (term.length < MIN_TERM_LENGTH || term.length > MAX_TERM_LENGTH) {
    throw new InvalidUploadError(`Names need ${MIN_TERM_LENGTH} to ${MAX_TERM_LENGTH} characters.`);
  }
  return term;
}

function readArea(value: unknown): Edits["areas"][number] {
  const area = (value ?? {}) as Record<string, unknown>;
  const number = (key: string) => {
    if (!Number.isFinite(area[key])) throw new InvalidUploadError(`An area needs \`${key}\`.`);
    return area[key] as number;
  };
  return {
    page: number("page"),
    left: number("left"),
    top: number("top"),
    right: number("right"),
    bottom: number("bottom"),
  };
}

async function readUpload(file: File): Promise<Buffer> {
  if (file.size > MAX_FILE_BYTES) {
    throw new InvalidUploadError(`Files can be at most ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
  }
  const data = Buffer.from(await file.arrayBuffer());
  if (data.subarray(0, PDF_MAGIC.length).toString("latin1") !== PDF_MAGIC) {
    throw new InvalidUploadError("Only PDF files are accepted. Export slides to PDF first.");
  }
  return data;
}
