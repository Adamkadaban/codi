import { describe, expect, it } from "vitest";

import { TaskQueue } from "@/lib/submissions/limits";

describe("TaskQueue", () => {
  it("tells tasks their place and frees the place of one that gives up", async () => {
    const queue = new TaskQueue(3);
    const finish: (() => void)[] = [];
    const wait = () => new Promise<void>((done) => finish.push(done));
    const places: number[] = [];
    const leaving = new AbortController();

    const first = queue.run(wait);
    const second = queue.run(wait, { signal: leaving.signal });
    const third = queue.run(wait, { onAhead: (ahead) => places.push(ahead) });
    await expect(queue.run(wait)).rejects.toThrow("Several teams");

    leaving.abort();
    await expect(queue.run(wait, { signal: leaving.signal })).rejects.toThrow(/abort/i);
    const fourth = queue.run(wait);
    expect(places).toEqual([2, 1]);

    finish[0]();
    await first;
    await expect(second).rejects.toThrow();
    finish[1]();
    await third;
    expect(places).toEqual([2, 1, 0]);
    finish[2]();
    await fourth;
  });
});
