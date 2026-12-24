import { createHash } from "node:crypto";

import { deriveKey, open, seal } from "../seal.ts";
import type { TeamRecord } from "../types.ts";
import type { LedgerRecord, LedgerStore } from "./store.ts";

interface Entry {
  count: number;
  digest: string;
}

const NOTHING = digestOf(undefined);

/**
 * Remembers the latest version of each team's draft where the operator cannot rewind it. Otherwise they could put
 * back an older draft with fewer redactions, still marked as reviewed, and the team would submit that one.
 */
export class DraftLog {
  private readonly openStore: (teamId: string) => LedgerStore;
  private readonly key: Buffer;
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

  async isLatest(teamId: string, team: TeamRecord | undefined): Promise<boolean> {
    if (!this.latest.has(teamId)) this.latest.set(teamId, await this.read(teamId));
    return this.isKnown(teamId, team);
  }

  /** Compares with what was last read or recorded, without asking the store. */
  isKnown(teamId: string, team: TeamRecord | undefined): boolean {
    return this.latest.get(teamId)?.digest === digestOf(team);
  }

  async record(teamId: string, team: TeamRecord | undefined): Promise<void> {
    if (await this.isLatest(teamId, team)) return;
    const entry: Entry = { count: this.latest.get(teamId)!.count + 1, digest: digestOf(team) };
    const sealed = seal(this.key, contextOf(teamId), Buffer.from(JSON.stringify(entry)));
    await this.openStore(teamId).append(sealed.toString("base64"));
    this.latest.set(teamId, entry);
  }

  private async read(teamId: string): Promise<Entry> {
    let latest: Entry = { count: 0, digest: NOTHING };
    let isComplete = true;
    for (const record of await this.openStore(teamId).read()) {
      const entry = this.openRecord(teamId, record);
      if (!entry) isComplete = false;
      else if (entry.count > latest.count) latest = entry;
    }
    // The one that can't be read may have been the latest, so then no draft counts as that.
    return isComplete ? latest : { ...latest, digest: "unknown" };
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

function digestOf(team: TeamRecord | undefined): string {
  const files = team?.draft?.map(({ blobId }) => blobId) ?? [];
  const content = team?.draft ? [team.accessKeyHash, ...files] : [];
  return createHash("sha256").update(content.join("\n")).digest("hex");
}
