import { describe, expect, it } from "vitest";

import { SealError } from "@/lib/errors";
import { deriveKey, open, seal } from "@/lib/seal";

const key = deriveKey(Buffer.alloc(32, 7), "test");
const secret = Buffer.from("regional report");

describe("seal", () => {
  it("round-trips", () => {
    expect(open(key, "documents/a", seal(key, "documents/a", secret))).toEqual(secret);
  });

  it("refuses a blob moved to another path", () => {
    expect(() => open(key, "documents/b", seal(key, "documents/a", secret))).toThrow(SealError);
  });

  it("refuses modified ciphertext, truncated blobs, and other keys", () => {
    const sealed = seal(key, "state", secret);
    const modified = Buffer.from(sealed);
    modified[modified.length - 1] ^= 1;
    expect(() => open(key, "state", modified)).toThrow(SealError);
    expect(() => open(key, "state", sealed.subarray(0, 20))).toThrow(SealError);
    expect(() => open(deriveKey(key, "other"), "state", sealed)).toThrow(SealError);
  });
});
