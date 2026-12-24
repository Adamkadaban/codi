import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { KINDS, type Kind, type Reading } from "@/lib/checks/document-check";
import { leftoverNames } from "@/lib/checks/leftover-names";
import { fetchVerified } from "@/lib/model-file";
import { findCopied, fingerprint } from "@/lib/checks/past-documents";
import { sampleDocument } from "@/lib/checks/sample-pages";
import { judge, readingProblem, type DocumentFacts } from "@/lib/checks/verdict";

const CLIENT = { name: "Robert A. Kalka Skyport", aliases: ["RAKMS"] };
const WORDS = "server login account password network finding access remote service admin".split(
  " ",
);
const word = (index: number) => WORDS[(index * index + (index >> 3)) % WORDS.length];
const SENTENCES = Array.from(
  { length: 60 },
  (_, index) =>
    `The ${word(index)} on the ${word(index + 7)} and ${word(index * 3 + 1)} is open to the ${word(index * 5 + 2)}.`,
);

function report(text = "", pages = 3): DocumentFacts {
  return {
    pages: Array.from({ length: pages }, () => `${text}\n${SENTENCES.join("\n")}`),
    landscape: 0,
  };
}

function reading(kind: Kind, probability = 0.99, client = ""): Reading {
  const kinds = Object.keys(KINDS) as Kind[];
  const rest = (1 - probability) / (kinds.length - 1);
  const probabilities = Object.fromEntries(
    kinds.map((name) => [name, name === kind ? probability : rest]),
  ) as Record<Kind, number>;
  return { probabilities, bodyProbabilities: null, names: { client, people: [], schools: [] } };
}

describe("judge", () => {
  const verdict = (
    facts: DocumentFacts,
    answer: Reading,
    slot: "report" | "presentation" = "report",
  ) => judge(facts, slot, CLIENT, answer).verdict;

  it("accepts a report that names this season's client, also by its abbreviation", () => {
    expect(verdict(report("For RAKMS", 1), reading("pentest_report"))).toBe("ok");
  });

  it("blocks another kind of document only when the model is nearly certain", () => {
    expect(verdict(report("RAKMS", 1), reading("research_paper"))).toBe("wrong");
    expect(verdict(report("RAKMS", 1), reading("research_paper", 0.4))).toBe("unsure");
  });

  it("only doubts a report that never names the client, whatever client the model found", () => {
    const other = report("Prepared for XXX XXXX");
    expect(verdict(other, reading("pentest_report", 0.99, "XXX XXXX"))).toBe("unsure");
  });

  it("blocks a report uploaded as the presentation", () => {
    expect(verdict(report("RAKMS", 1), reading("pentest_report"), "presentation")).toBe("wrong");
  });

  it("only doubts an unusual page layout when the model does not agree", () => {
    const landscape = { pages: [`RAKMS ${SENTENCES.slice(0, 8).join(" ")}`], landscape: 1 };
    expect(verdict(landscape, reading("pentest_report"))).toBe("unsure");
    expect(verdict(landscape, reading("pentest_slides"))).toBe("wrong");
  });

  it("does not accept the same page repeated to look like a report", () => {
    expect(verdict(report("RAKMS", 20), reading("pentest_report"))).toBe("unsure");
  });

  it("doubts a report whose inside looks like something else", () => {
    const answer = reading("pentest_report");
    answer.bodyProbabilities = reading("research_paper", 0.999).probabilities;
    expect(verdict(report("RAKMS", 1), answer)).toBe("unsure");
  });

  it("skips the client check when the season names none", () => {
    expect(judge(report("", 1), "report", null, reading("pentest_report")).verdict).toBe("ok");
  });
});

describe("findCopied", () => {
  const text = (seed: number) =>
    Array.from({ length: 900 }, (_, index) => `w${(index * index * 31 + seed * index) % 997}`);
  const past = [fingerprint("2021 report", [text(1).join(" ")])!];

  it("recognises an old report with a new client name and extra pages", () => {
    const edited = text(1).map((item, index) => (index % 40 === 0 ? "Skyport" : item));
    expect(findCopied([edited.join(" "), text(2).join(" ")], past)).toBe("2021 report");
  });

  it("allows a report that reuses a quarter of an old one", () => {
    const reused = [...text(1).slice(0, 225), ...text(2)];
    expect(findCopied([reused.join(" ")], past)).toBeNull();
  });
});

describe("readingProblem", () => {
  it("reports scans and broken fonts but not ordinary text", () => {
    expect(readingProblem("Cover page")).toMatch(/little or no readable text/);
    expect(readingProblem("xqzt wvkpl ".repeat(80))).toMatch(/could not be read properly/);
    expect(readingProblem(SENTENCES.join("\n"))).toBeNull();
  });
});

describe("leftoverNames", () => {
  it("drops names the model made up, the client and single words", () => {
    const names = {
      client: "",
      people: ["Maya Okonkwo", "Jon Invented", "Admin", "Example University."],
      schools: ["Example University", "RAKMS"],
    };
    const text = "RAKMS Admin. Written by Maya Okonkwo of Example University.";
    expect(leftoverNames([text], CLIENT, names)).toEqual(["Maya Okonkwo", "Example University"]);
  });
});

describe("sampleDocument", () => {
  it("shows the start, middle and end of a long document within the limit", () => {
    const pages = Array.from({ length: 80 }, (_, index) => `${"word ".repeat(index + 200)}end`);
    pages[0] = `Opening ${pages[0]}`;
    pages[79] = `${pages[79]} Closing`;
    const sample = sampleDocument(pages, { maxCharacters: 7000 });
    expect(sample.length).toBeLessThan(7200);
    expect(sample).toContain("Opening");
    expect(sample).toContain("== MIDDLE ==");
    expect(sample).toMatch(/Closing$/);
  });
});

describe("fetchVerified", () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  async function serve(body: string): Promise<string> {
    server = createServer((_request, response) => response.end(body));
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/model`;
  }
  const sha256 = createHash("sha256").update("the real model").digest("hex");
  const target = () => path.join(mkdtempSync(path.join(tmpdir(), "cd-model-")), "model");

  it("keeps a file with the expected hash", async () => {
    const file = target();
    await fetchVerified({ url: await serve("the real model"), sha256 }, file);
    expect(readFileSync(file, "utf8")).toBe("the real model");
  });

  it("deletes a file the host has changed", async () => {
    const file = target();
    const source = { url: await serve("a different model"), sha256 };
    await expect(fetchVerified(source, file)).rejects.toThrow("wrong hash");
    expect(readdirSync(path.dirname(file))).toEqual([]);
  });
});
