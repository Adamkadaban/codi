import { BusyError, PortalAuthError } from "../errors.ts";

const WINDOW_MS = 10 * 60_000;
const MAX_FAILURES = 10;
const MAX_TRACKED_NAMES = 10_000;

interface Place {
  /** Told how many are ahead whenever that changes. */
  onAhead: (ahead: number) => void;
}

/** Runs tasks one after another and turns new ones away once too many are waiting. */
export class TaskQueue {
  private last: Promise<unknown> = Promise.resolve();
  private readonly line: Place[] = [];
  private readonly maxWaiting: number;

  constructor(maxWaiting: number) {
    this.maxWaiting = maxWaiting;
  }

  /** An aborted task gives up its place at once if it has not started; a running one must stop itself. */
  async run<T>(
    task: () => Promise<T>,
    { onAhead = () => undefined, signal }: Partial<Place> & { signal?: AbortSignal } = {},
  ): Promise<T> {
    signal?.throwIfAborted();
    if (this.line.length >= this.maxWaiting) {
      throw new BusyError("Several teams are doing this right now. Try again in a minute.");
    }
    const place = { onAhead };
    this.line.push(place);
    onAhead(this.line.length - 1);
    const leaveEarly = () => {
      if (this.line[0] !== place) this.leave(place);
    };
    signal?.addEventListener("abort", leaveEarly, { once: true });

    const result = this.last.then(() => {
      signal?.throwIfAborted();
      return task();
    });
    this.last = result.catch(() => undefined);
    try {
      return await result;
    } finally {
      signal?.removeEventListener("abort", leaveEarly);
      this.leave(place);
    }
  }

  private leave(place: Place): void {
    const index = this.line.indexOf(place);
    if (index === -1) return;
    this.line.splice(index, 1);
    this.line.slice(index).forEach(({ onAhead }, offset) => onAhead(index + offset));
  }
}

/**
 * Stops the app from being used to guess portal passwords. It counts failures per username, because Azure
 * hides visitors behind shared addresses and an address limit would lock out everyone at once.
 */
export class FailureLimiter {
  private readonly failures = new Map<string, number[]>();

  async guard<T>(username: string, signIn: () => Promise<T>, now = Date.now()): Promise<T> {
    const name = username.trim().toLowerCase();
    const recent = (this.failures.get(name) ?? []).filter((time) => now - time < WINDOW_MS);
    if (recent.length >= MAX_FAILURES) {
      throw new BusyError("Too many failed sign-ins for that account. Try again in ten minutes.");
    }
    try {
      return await signIn();
    } catch (error) {
      if (error instanceof PortalAuthError) this.record(name, [...recent, now]);
      throw error;
    }
  }

  private record(name: string, times: number[]): void {
    if (this.failures.size >= MAX_TRACKED_NAMES) this.failures.clear();
    this.failures.set(name, times);
  }
}
