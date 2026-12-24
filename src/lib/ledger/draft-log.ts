import { createHash } from "node:crypto";

import { deriveKey, open, seal } from "../seal.ts";
import type { TeamRecord } from "../types.ts";
import type { LedgerRecord, LedgerStore } from "./store.ts";

interface Entry {
  count: number;
  digest: string;
}

const NOTHING = digestOf(undefined);
const UNKNOWN = "unknown";

/**
 * Remembers the latest version of each team's draft where the operator cannot rewind it. Otherwise they could put
 * back an older draft with fewer redactions, still marked as reviewed, and the team would submit that one.
 */
export class DraftLog {
  private readonly openStore: (teamId: string) => LedgerStore;
  private readonly key: Buffer;
  private readonly stores = new Map<string, LedgerStore>();
  private readonly latest = new Map<string, Entry>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(openStore: (teamId: string) => LedgerStore, master: Buffer) {
    this.openStore = openStore;
    this.key = deriveKey(master, "drafts/v1");
  }

  /** Runs one change at a time, so that nobody compares a draft while its new version is not recorded yet. */
  exclusively<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Reads what is recorded, which another copy of the server may have added to. */
  async refresh(teamId: string): Promise<void> {
    this.latest.set(teamId, await this.read(teamId));
  }

  /** Reads what is recorded unless that has been done before. */
  async prepare(teamId: string): Promise<void> {
    if (!this.latest.has(teamId)) await this.refresh(teamId);
  }

  /** Compares with what was last read or recorded, without asking the store. */
  isLatest(teamId: string, team: TeamRecord | undefined): boolean {
    return this.latest.get(teamId)?.digest === digestOf(team);
  }

  async record(teamId: string, team: TeamRecord | undefined): Promise<void> {
    if (this.isLatest(teamId, team)) return;
    const entry: Entry = { count: this.latest.get(teamId)!.count + 1, digest: digestOf(team) };
    this.latest.delete(teamId); // until this is known to be saved
    const sealed = seal(this.key, contextOf(teamId), Buffer.from(JSON.stringify(entry)));
    await this.storeOf(teamId).append(sealed.toString("base64"));
    this.latest.set(teamId, entry);
  }

  private async read(teamId: string): Promise<Entry> {
    let latest: Entry = { count: 0, digest: NOTHING };
    let isClear = true;
    for (const record of await this.storeOf(teamId).read()) {
      const entry = this.openRecord(teamId, record);
      if (!entry) isClear = false;
      else if (entry.count > latest.count) latest = entry;
      else if (entry.count === latest.count && entry.digest !== latest.digest) {
        latest = { count: entry.count, digest: UNKNOWN }; // two copies of the server wrote at once
      }
    }
    // A record that can't be read may have been the latest, so then no draft counts as that.
    return isClear ? latest : { ...latest, digest: UNKNOWN };
  }

  private storeOf(teamId: string): LedgerStore {
    const store = this.stores.get(teamId) ?? this.openStore(teamId);
    this.stores.set(teamId, store);
    return store;
  }

  private openRecord(teamId: string, { value }: LedgerRecord): Entry | null {
    if (value === null) return null;
    try {
      const entry = open(this.key, contextOf(teamId), Buffer.from(value, "base64"));
      return JSON.parse(entry.toString("utf8")) as Entry;
    } catch {
      return null;
    }
  }
}

function contextOf(teamId: string): string {
  return `draft-log/${teamId}`;
}

/** Covers everything that a team decides about its draft. What the check says about a file isn't part of that. */
export function digestOf(team: TeamRecord | undefined): string {
  const content = team?.draft && {
    accessKeyHash: team.accessKeyHash,
    terms: team.terms,
    wasRestored: team.wasRestored ?? false,
    files: team.draft.map(({ blobId, isReviewed }) => [blobId, isReviewed]),
  };
  return createHash("sha256")
    .update(JSON.stringify(content ?? null))
    .digest("hex");
}
