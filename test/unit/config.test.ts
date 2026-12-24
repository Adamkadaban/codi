import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { loadConfig } from "@/lib/config";

const demo = loadConfig("demo");

function load(changes: object) {
  const root = mkdtempSync(path.join(tmpdir(), "cd-config-"));
  writeFileSync(path.join(root, "season.json"), JSON.stringify({ ...demo, ...changes }));
  return () => loadConfig("season", root);
}

describe("loadConfig", () => {
  it("refuses rosters where two teams would share an identity or a public folder", () => {
    expect(load({ teams: ["Team A", "Team B"] })().teams).toHaveLength(2);
    expect(load({ teams: ["Team A", "team  a"] })).toThrow(/differ only/);
    expect(load({ teams: ["Team A", "Team-A"] })).toThrow(/differ only/);
    expect(load({ teams: [] })).toThrow(/non-empty/);
  });

  it("needs to know where feedback is only if it comes from the portal", () => {
    const portal = { ...demo.portal, feedbackPath: undefined };
    expect(load({ portal })).toThrow(/feedbackPath/);
    const documents = demo.documents.map((document) => ({ ...document, source: "upload" }));
    expect(load({ portal, documents })).not.toThrow();
  });

  it("only needs the season and the teams added to the file for the real portal", () => {
    const { portal, documents } = JSON.parse(readTemplate()) as typeof demo;
    expect(load({ portal, documents })).not.toThrow();
  });
});

function readTemplate(): string {
  return readFileSync(path.join(process.cwd(), "config", "cptc.json"), "utf8");
}
