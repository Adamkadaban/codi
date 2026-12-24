import { deriveKey, open, seal } from "../seal.ts";
import { WriteConflictError, type StorageBackend } from "../storage/backend.ts";
import type { CompetitionState } from "../types.ts";

const STATE_PATH = "state";
const MAX_ATTEMPTS = 5;

const EMPTY_STATE: CompetitionState = {
  version: 1,
  teams: {},
  release: { status: "private", releasedAt: null },
};

/** Keeps the competition state in one sealed blob, updated with compare-and-swap so no submission is lost. */
export class StateStore {
  private readonly storage: StorageBackend;
  private readonly key: Buffer;
  private lastUpdate: Promise<unknown> = Promise.resolve();

  constructor(storage: StorageBackend, master: Buffer) {
    this.storage = storage;
    this.key = deriveKey(master, "state/v1");
  }

  async read(): Promise<CompetitionState> {
    return (await this.load()).state;
  }

  /** Applies `change` to the latest state; it may run again if another process wrote first. */
  update<T>(change: (state: CompetitionState) => T): Promise<T> {
    const update = this.lastUpdate.then(() => this.compareAndSwap(change));
    this.lastUpdate = update.catch(() => undefined);
    return update;
  }

  private async compareAndSwap<T>(change: (state: CompetitionState) => T): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const { state, etag } = await this.load();
      const result = change(state);
      const sealed = seal(this.key, STATE_PATH, Buffer.from(JSON.stringify(state)));
      try {
        await this.storage.write(STATE_PATH, sealed, { ifMatch: etag });
        return result;
      } catch (error) {
        if (!(error instanceof WriteConflictError) || attempt === MAX_ATTEMPTS) throw error;
      }
    }
  }

  private async load(): Promise<{ state: CompetitionState; etag: string | null }> {
    const blob = await this.storage.read(STATE_PATH);
    if (!blob) return { state: structuredClone(EMPTY_STATE), etag: null };
    const state = JSON.parse(open(this.key, STATE_PATH, blob.data).toString("utf8"));
    return { state: state as CompetitionState, etag: blob.etag };
  }
}
