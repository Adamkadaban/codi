import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { findPolicyFile } from "../../tools/published";

describe("findPolicyFile", () => {
  it("finds the policy of exactly that address, or nothing", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "cd-published-"));
    for (const name of ["one", "two"]) {
      const settings = { CD_PUBLIC_HOST: `${name}.example` };
      writeFileSync(path.join(directory, `${name}.json`), JSON.stringify({ settings }));
    }
    expect(findPolicyFile("two.example", directory)).toBe(path.join(directory, "two.policy"));
    expect(findPolicyFile("evil-two.example", directory)).toBeNull();
    expect(findPolicyFile("two.example", path.join(directory, "missing"))).toBeNull();
  });
});
