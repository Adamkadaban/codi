import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  WriteConflictError,
  type StorageBackend,
  type StoredBlob,
  type WriteCondition,
} from "./backend.ts";

/** Filesystem storage for development and tests. */
export class LocalStorage implements StorageBackend {
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  async read(blobPath: string): Promise<StoredBlob | null> {
    try {
      const data = await readFile(this.resolve("private", blobPath));
      return { data, etag: createHash("sha256").update(data).digest("hex") };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async write(blobPath: string, data: Buffer, condition?: WriteCondition): Promise<void> {
    if (condition) {
      const current = await this.read(blobPath);
      if ((current?.etag ?? null) !== condition.ifMatch) throw new WriteConflictError(blobPath);
    }
    await this.put(this.resolve("private", blobPath), data);
  }

  async remove(blobPath: string): Promise<void> {
    await rm(this.resolve("private", blobPath), { force: true });
  }

  async publish(blobPath: string, data: Buffer): Promise<void> {
    await this.put(this.resolve("public", blobPath), data);
  }

  private async put(target: string, data: Buffer): Promise<void> {
    await mkdir(path.dirname(target), { recursive: true });
    const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, data, { mode: 0o600 });
    await rename(temporary, target);
  }

  private resolve(area: "private" | "public", blobPath: string): string {
    const base = path.join(this.root, area);
    const resolved = path.resolve(base, blobPath);
    if (!resolved.startsWith(base + path.sep)) {
      throw new Error(`Path escapes storage root: ${blobPath}`);
    }
    return resolved;
  }
}
