import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";

export interface ModelSource {
  url: string;
  sha256: string;
}

const TIMEOUT_MS = 10 * 60_000;

/** Writes the file under its final name only after its hash matches. */
export async function fetchVerified(source: ModelSource, target: string): Promise<string> {
  const partial = `${target}.${randomUUID()}`;
  try {
    const response = await fetch(source.url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok || !response.body) throw new Error(`The host answered ${response.status}`);
    const hash = createHash("sha256");
    const hashing = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(response.body as ReadableStream),
      hashing,
      createWriteStream(partial),
    );
    if (hash.digest("hex") !== source.sha256) throw new Error("The file has the wrong hash");
    await rename(partial, target);
    return target;
  } finally {
    await rm(partial, { force: true });
  }
}
