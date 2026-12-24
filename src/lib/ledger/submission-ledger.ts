import { createHash } from "node:crypto";

import { StaleStorageError } from "../errors.ts";
import { deriveKey, open, seal } from "../seal.ts";
import type { CompetitionState, DocumentMetadata } from "../types.ts";
import type { LedgerRecord, LedgerStore } from "./store.ts";

const CONTEXT = "submission-ledger";
const MAX_AGE_MS = 60_000;
const MAX_ATTEMPTS = 4;

/**
 * Remembers which submissions were accepted, somewhere the operator cannot rewind.
 *
 * The operator can copy the encrypted storage and start the same approved code on the copy, or put an old
 * version back. Both copies share this ledger, so a submission accepted by one is visible to the other, and a
 * copy whose storage does not match the ledger stops sharing documents.
 */
export class SubmissionLedger {
  private readonly store: LedgerStore;
  private readonly key: Buffer;
  /** Digest of the documents each team submitted, by team ID. */
  private entries = new Map<string, string>();
  private readAt = 0;
  private reading: Promise<void> = Promise.resolve();
  private nextReading: Promise<void> | null = null;

  constructor(store: LedgerStore, master: Buffer) {
    this.store = store;
    this.key = deriveKey(master, "ledger/v1");
  }

  /** Permanently records a submission. Must succeed before the submission unlocks anything. */
  async record(teamId: string, documents: DocumentMetadata[]): Promise<void> {
    await this.refresh();
    if (this.entries.has(teamId)) return;
    const entry = Buffer.from(JSON.stringify({ teamId, digest: digestOf(documents) }));
    await this.store.append(seal(this.key, CONTEXT, entry).toString("base64"));
    await this.refresh();
    if (!this.entries.has(teamId)) throw new Error("The ledger did not keep the submission");
  }

  has(teamId: string): boolean {
    return this.entries.has(teamId);
  }

  /**
   * Returns the state once it holds exactly the submissions that were ever accepted, or throws. Another
   * request may be between writing one and the other, so a mismatch only counts if it survives re-reading.
   */
  async readCurrent(readState: () => Promise<CompetitionState>): Promise<CompetitionState> {
    if (Date.now() - this.readAt > MAX_AGE_MS) await this.refresh();
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (attempt > 0) await this.refresh();
      const state = await readState();
      if (this.matches(state)) return state;
    }
    throw new StaleStorageError();
  }

  private matches(state: CompetitionState): boolean {
    const teams = Object.values(state.teams);
    const everyEntryIsStored = [...this.entries].every(([teamId, digest]) => {
      const submission = state.teams[teamId]?.submission;
      return submission && digestOf(submission.documents) === digest;
    });
    const everySubmissionIsRecorded = teams.every(
      ({ teamId, submission }) => !submission?.isRecorded || this.entries.has(teamId),
    );
    return everyEntryIsStored && everySubmissionIsRecorded;
  }

  /**
   * Reads one at a time: a slow answer from before a submission would otherwise look as if a record had
   * vanished. Callers share a reading only if it has not started, so each sees everything written before.
   */
  private refresh(): Promise<void> {
    this.nextReading ??= this.reading
      .catch(() => undefined)
      .then(() => {
        this.nextReading = null;
        this.reading = this.readStore();
        return this.reading;
      });
    return this.nextReading;
  }

  private async readStore(): Promise<void> {
    const records = await this.store.read();
    const entries = new Map<string, string>();
    for (const record of records) {
      const { teamId, digest } = this.openRecord(record);
      if ((entries.get(teamId) ?? digest) !== digest) throw new StaleStorageError();
      entries.set(teamId, digest);
    }
    // Records cannot disappear, so fewer than before means that the ledger itself was tampered with.
    if ([...this.entries.keys()].some((teamId) => !entries.has(teamId))) {
      throw new StaleStorageError();
    }
    this.entries = entries;
    this.readAt = Date.now();
  }

  /** Only this app can write a valid record, so anything else is interference by the operator. */
  private openRecord({ value }: LedgerRecord): { teamId: string; digest: string } {
    if (value === null) throw new StaleStorageError();
    try {
      const entry = open(this.key, CONTEXT, Buffer.from(value, "base64"));
      return JSON.parse(entry.toString("utf8")) as { teamId: string; digest: string };
    } catch {
      throw new StaleStorageError();
    }
  }
}

function digestOf(documents: DocumentMetadata[]): string {
  const hashes = documents.map(({ stage, type, sha256 }) => `${stage}-${type}:${sha256}`).sort();
  return createHash("sha256").update(hashes.join("\n")).digest("hex");
}
