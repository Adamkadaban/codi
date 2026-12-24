import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { LedgerRecord, LedgerStore } from "./store.ts";

/** A file standing in for the ledger in development. It protects nothing. */
export class LocalLedger implements LedgerStore {
  private readonly file: string;

  constructor(directory: string, name = "ledger") {
    this.file = path.join(directory, `${name}.jsonl`);
  }

  async read(): Promise<LedgerRecord[]> {
    const lines = await readFile(this.file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    return lines
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as LedgerRecord);
  }

  async append(value: string): Promise<LedgerRecord> {
    const record = { id: randomUUID(), enabled: true, value };
    await mkdir(path.dirname(this.file), { recursive: true });
    await appendFile(this.file, `${JSON.stringify(record)}\n`);
    return record;
  }
}
