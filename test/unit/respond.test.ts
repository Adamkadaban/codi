import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalAuthError } from "@/lib/errors";
import { respondWithProgress } from "@/lib/http/respond";

const linesOf = async (response: Response) =>
  (await response.text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as object);

describe("respondWithProgress", () => {
  afterEach(() => vi.useRealTimers());

  it("streams progress, then the result", async () => {
    const response = respondWithProgress<number>(async (onProgress) => {
      onProgress(1);
      onProgress(2);
      return { accessKey: "key" };
    });
    expect(await linesOf(response)).toEqual([
      { progress: 1 },
      { progress: 2 },
      { accessKey: "key" },
    ]);
  });

  it("explains expected failures and hides others", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failWith = (error: Error) => linesOf(respondWithProgress(() => Promise.reject(error)));
    expect(await failWith(new PortalAuthError("Wrong password."))).toEqual([
      { error: "Wrong password." },
    ]);
    expect(await failWith(new Error("vault secret"))).toEqual([
      { error: "Something went wrong on our side." },
    ]);
  });

  it("keeps a silent connection alive, and survives a visitor who leaves", async () => {
    vi.useFakeTimers();
    let finish: (result: object) => void = () => undefined;
    let visitor: AbortSignal | undefined;
    const response = respondWithProgress((_onProgress, signal) => {
      visitor = signal;
      return new Promise<object>((done) => (finish = done));
    });
    const reader = response.body!.getReader();
    const first = reader.read();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(new TextDecoder().decode((await first).value)).toBe('{"progress":null}\n');
    await reader.cancel();
    expect(visitor!.aborted).toBe(true);
    finish({});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
