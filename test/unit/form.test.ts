import { describe, expect, it } from "vitest";

import { readEdits } from "@/lib/http/form";

describe("readEdits", () => {
  const read = (terms: unknown[]) => readEdits({ hash: "abc", areas: [], terms }).edits.terms;

  it("keeps a name with a comma in one piece, so nothing beyond the preview is blacked out", () => {
    expect(read([" Acme, Inc "])).toEqual(["Acme, Inc"]);
  });

  it("refuses terms that would match almost anything", () => {
    for (const term of ["a", "", 7]) expect(() => read([term])).toThrow(/characters/);
  });
});
