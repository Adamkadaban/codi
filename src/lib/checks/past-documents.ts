import { createHash } from "node:crypto";

/** A published document from an earlier season, reduced to hashes of some of its eight-word phrases. */
export interface PastDocument {
  name: string;
  /** Base64 of hashes of `HASH_BYTES` each. */
  phrases: string;
}

const PHRASE_WORDS = 8;
const HASH_BYTES = 6;
/** The lowest hashes are an even sample of the text, and this many estimate a share to within a few percent. */
const SAMPLE_SIZE = 256;
const MIN_SAMPLE_SIZE = 64;
/** Teams reuse up to a quarter of their own older reports. Copies with a new client name keep about 90%. */
const COPY_SHARE = 0.5;

/** Returns null for a document with too little text to recognise, such as a scan. */
export function fingerprint(name: string, pages: string[]): PastDocument | null {
  const hashes = [...phraseHashes(pages)].sort().slice(0, SAMPLE_SIZE);
  if (hashes.length < MIN_SAMPLE_SIZE) return null;
  return { name, phrases: Buffer.from(hashes.join(""), "hex").toString("base64") };
}

/** Finds the past document that this text contains most of, even with names changed or pages added. */
export function findCopied(pages: string[], past: PastDocument[]): string | null {
  const present = phraseHashes(pages);
  const best = past
    .map((document) => ({ name: document.name, share: shareFound(document, present) }))
    .reduce((a, b) => (b.share > a.share ? b : a), { name: "", share: 0 });
  return best.share >= COPY_SHARE ? best.name : null;
}

export function shareFound({ phrases }: PastDocument, present: Set<string>): number {
  const hashes = Buffer.from(phrases, "base64").toString("hex").match(/.{12}/g) ?? [];
  return hashes.filter((hash) => present.has(hash)).length / Math.max(1, hashes.length);
}

export function phraseHashes(pages: string[]): Set<string> {
  const words =
    pages
      .join("\n")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const hashes = new Set<string>();
  for (let index = 0; index + PHRASE_WORDS <= words.length; index++) {
    const phrase = words.slice(index, index + PHRASE_WORDS).join(" ");
    hashes.add(
      createHash("sha256")
        .update(phrase)
        .digest("hex")
        .slice(0, HASH_BYTES * 2),
    );
  }
  return hashes;
}
