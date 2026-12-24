import { textOf, type PageFile } from "../../src/lib/redaction/page-file.ts";
import type { Redactor } from "../../src/lib/submissions/service.ts";

const FAKE_TEXT = `By Jordan Rivera. ${"The login form is open to SQL injection. ".repeat(3)}`;

const asPageFile = (data: Buffer, text: string): PageFile => ({
  data,
  layout: [
    {
      width: 612,
      height: 792,
      image: { start: 0, length: data.length },
      texts: [{ text, boxes: "", kind: "layer" }],
    },
  ],
});

/** Stands in for redaction where a test is about something else, because the real one takes seconds. */
export const fakeRedactor: Redactor = {
  redact: async (data, _terms, options = {}) => {
    options.onPage?.(1, 1);
    await new Promise((done) => setTimeout(done, 1));
    options.signal?.throwIfAborted();
    return {
      ...asPageFile(data, FAKE_TEXT),
      redactionCount: 0,
      originalLength: FAKE_TEXT.length,
      unclearPages: [],
    };
  },
  edit: async ({ data, layout }, { areas, terms }) => {
    const text = terms.reduce((rest, term) => rest.replaceAll(term, ""), textOf(layout));
    const addedCount = areas.length + (text === textOf(layout) ? 0 : 1);
    return {
      ...asPageFile(Buffer.concat([data, Buffer.from(" ")]), text),
      addedCount,
      missedTerms: [],
    };
  },
};
