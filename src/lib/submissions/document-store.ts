import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

import type { EditedFile } from "../redaction/edit.ts";
import { readableLength, type PageFile, type PageLayout } from "../redaction/page-file.ts";
import type { RedactedFile } from "../redaction/pdf.ts";
import { deriveKey, open, seal } from "../seal.ts";
import type { StorageBackend } from "../storage/backend.ts";
import type { DocumentCheck, DocumentMetadata, DocumentRequirement } from "../types.ts";

const compress = promisify(gzip);
const decompress = promisify(gunzip);

const FROM_PORTAL: DocumentCheck = {
  verdict: "ok",
  reason: "Fetched from the CPTC portal.",
  names: [],
};

const UPLOADED_FEEDBACK: DocumentCheck = {
  verdict: "unsure",
  reason: "This feedback was uploaded, not fetched from the portal.",
  names: [],
};

/** The model only knows reports and presentations. Null means that the document still has to be checked. */
function initialCheck({ type, source }: DocumentRequirement): DocumentCheck | null {
  if (source === "portal") return FROM_PORTAL;
  return type === "scoring-feedback" ? UPLOADED_FEEDBACK : null;
}

const MAX_CACHED_BYTES = 256 * 1024 * 1024;

interface CachedFile {
  file: Promise<PageFile>;
  /** Zero until it is loaded. */
  bytes: number;
}

/** Stores redacted documents sealed under their own path, with the layout of their pages while in a draft. */
export class DocumentStore {
  private readonly storage: StorageBackend;
  private readonly key: Buffer;
  /** The latest drafts opened, because a browser asks for their pages one by one. */
  private readonly cache = new Map<string, CachedFile>();

  constructor(storage: StorageBackend, master: Buffer) {
    this.storage = storage;
    this.key = deriveKey(master, "documents/v1");
  }

  async save(
    teamId: string,
    requirement: DocumentRequirement,
    { data, layout, redactionCount, originalLength, unclearPages }: RedactedFile,
  ): Promise<DocumentMetadata> {
    const { type, stage } = requirement;
    const document: DocumentMetadata = {
      id: randomUUID(),
      teamId,
      type,
      stage,
      filename: `${stage}-${type}.pdf`,
      redactionCount,
      textLength: { original: originalLength, left: readableLength(layout) },
      unclearPages,
      check: initialCheck(requirement),
      isReviewed: false,
      ...describe(data),
    };
    await this.write(document, { data, layout });
    return document;
  }

  /** Stores an edited version next to the old one, which stays until the caller has switched over. */
  async saveEdited(document: DocumentMetadata, file: EditedFile): Promise<DocumentMetadata> {
    const edited: DocumentMetadata = {
      ...document,
      redactionCount: document.redactionCount + file.addedCount,
      textLength: { ...document.textLength, left: readableLength(file.layout) },
      isReviewed: false,
      ...describe(file.data),
    };
    await this.write(edited, file);
    return edited;
  }

  load(document: DocumentMetadata): Promise<Buffer> {
    return this.read(pathOf(document));
  }

  /** Loads a document of a draft with the layout of its pages. */
  loadPages(document: DocumentMetadata): Promise<PageFile> {
    const cached = this.cache.get(document.blobId);
    if (cached) return cached.file;
    const entry: CachedFile = { file: this.readPages(document), bytes: 0 };
    this.cache.set(document.blobId, entry);
    entry.file.then(
      (file) => {
        entry.bytes = sizeOf(file);
        this.trimCache(document.blobId);
      },
      () => this.cache.delete(document.blobId),
    );
    return entry.file;
  }

  /** Drops the oldest files until the rest fits, but never the one that was just opened. */
  private trimCache(newest: string): void {
    let total = [...this.cache.values()].reduce((sum, { bytes }) => sum + bytes, 0);
    for (const [blobId, { bytes }] of this.cache) {
      if (total <= MAX_CACHED_BYTES) return;
      if (blobId === newest) continue;
      this.cache.delete(blobId);
      total -= bytes;
    }
  }

  async discard(documents: DocumentMetadata[]): Promise<void> {
    await this.discardLayouts(documents);
    await Promise.all(documents.map((document) => this.storage.remove(pathOf(document))));
  }

  /** Layouts are only needed for editing. */
  async discardLayouts(documents: DocumentMetadata[]): Promise<void> {
    for (const { blobId } of documents) this.cache.delete(blobId);
    await Promise.all(documents.map((document) => this.storage.remove(layoutPathOf(document))));
  }

  private async write(document: DocumentMetadata, { data, layout }: PageFile): Promise<void> {
    const packed = await compress(Buffer.from(JSON.stringify(layout)));
    for (const [path, content] of [
      [pathOf(document), data],
      [layoutPathOf(document), packed],
    ] as const) {
      await this.storage.write(path, seal(this.key, path, content));
    }
  }

  private async readPages(document: DocumentMetadata): Promise<PageFile> {
    const [data, packed] = await Promise.all([
      this.load(document),
      this.read(layoutPathOf(document)),
    ]);
    const layout = JSON.parse((await decompress(packed)).toString("utf8")) as PageLayout[];
    return { data, layout };
  }

  private async read(path: string): Promise<Buffer> {
    const blob = await this.storage.read(path);
    if (!blob) throw new Error(`Stored document is missing: ${path}`);
    return open(this.key, path, blob.data);
  }
}

function sizeOf({ data, layout }: PageFile): number {
  const texts = layout.flatMap((page) => page.texts);
  return texts.reduce((sum, { text, boxes }) => sum + 2 * text.length + boxes.length, data.length);
}

function describe(data: Buffer) {
  return {
    blobId: randomUUID(),
    sizeBytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
}

function pathOf(document: DocumentMetadata): string {
  return `documents/${document.teamId}/${document.blobId}`;
}

function layoutPathOf(document: DocumentMetadata): string {
  return `${pathOf(document)}.layout`;
}
