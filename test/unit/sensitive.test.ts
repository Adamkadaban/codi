import { describe, expect, it } from "vitest";

import { findSensitive, parseTerms } from "@/lib/redaction/sensitive";

const found = (text: string, terms: string[] = []) =>
  findSensitive(text, terms).map(({ start, end }) => text.slice(start, end));

describe("findSensitive", () => {
  it.each([
    "jordan.rivera+cptc@mail.school.edu",
    "josé@universität.de",
    "(555) 867-5309",
    "555-867-5309",
    "1-555-867-5309",
    "+44 20 7946 0958",
    "123-45-6789",
  ])("finds %s", (value) => {
    expect(found(`before ${value} after`)).toEqual([value]);
  });

  it.each([
    "10.0.0.255",
    "192.168.100.200:8080",
    "CVE-2021-44228",
    "aad3b435b51404eeaad3b435b51404ee",
    "1716370642",
    "2025-11-14 09:30",
    "S-1-5-21-3623811015-3361044348-30300820-1013",
  ])("leaves %s alone, since reports are full of them", (value) => {
    expect(found(`before ${value} after`)).toEqual([]);
  });

  it("matches a team's own terms as whole words, across line breaks and case", () => {
    expect(found("By JORDAN\r\nRivera and Jordana Rivera", ["Jordan Rivera"])).toEqual([
      "JORDAN\r\nRivera",
    ]);
  });

  it.each([
    ["an email wrapped after a dot", "jordan@school.\r\nedu", []],
    ["an email wrapped after the at sign", "jordan@\r\nschool.edu", []],
    ["an email hyphenated at a line end", "jordan\u0002rivera@school.edu", []],
    ["an email cut inside its domain", "jordan.rivera@scho\r\nol.edu", []],
    ["an email wrapped before its last name", "jordan.\r\nrivera@school.edu", []],
    ["an email wrapped before the at sign", "jordan\r\n@school.edu", []],
    ["an email wrapped before its ending", "jordan@school\r\n.edu", []],
    ["an email cut inside its ending", "jordan@school.e\r\ndu", []],
    ["an email in capitals cut inside its domain", "JORDAN@SCH\r\nOOL.EDU", []],
    ["an email in capitals", "JORDAN@SCHOOL.\r\nEDU", []],
    ["a name cut without a hyphen", "Montgom\r\nery", ["Montgomery"]],
    ["a handle cut without a hyphen", "xX_shadow_wal\r\nker_Xx", ["xX_shadow_walker_Xx"]],
    ["a double name split twice", "Montgom\u0002ery Smith\u0002Jones", ["Montgomery Smith-Jones"]],
    ["a phone number wrapped after a hyphen", "555-867-\r\n5309", []],
    ["a phone number wrapped after its area code", "(555)\r\n867-5309", []],
    ["a phone number wrapped at a space", "555 867\r\n5309", []],
    ["a social security number wrapped", "123-45-\r\n6789", []],
    ["a name hyphenated at a line end", "River\u0002a", ["Rivera"]],
    ["an acute accent as an apostrophe", "O\u00b4Brien", ["O'Brien"]],
    ["a curly apostrophe", "O\u2019Brien", ["O'Brien"]],
    ["accents stored either way", "Jose\u0301", ["Jos\u00e9"]],
    ["a name typed without its accent", "Jos\u00e9", ["Jose"]],
  ])("finds %s", (_case, value, terms) => {
    expect(found(`before ${value} after`, terms)).toEqual([value]);
  });

  it("leaves the lines around a match alone", () => {
    expect(found("Critical\r\njordan@school.edu\r\nRemediation")).toEqual(["jordan@school.edu"]);
    expect(found("Ask jordan@school.edu.\r\nNext finding")).toEqual(["jordan@school.edu"]);
    expect(found("jordan@school.edu\r\nexample.com")).toEqual(["jordan@school.edu"]);
    expect(found("443\r\n445\r\n3389\r\n139\r\n445\r\n5985")).toEqual([]);
    expect(found("Call\r\n555-867-5309\r\n2 findings")).toEqual(["555-867-5309"]);
  });

  it("stays fast on text designed to slow matching down", () => {
    const started = performance.now();
    for (const hostile of ["a", "a.", "a@", "1-", "+1 ", "a-\n"]) {
      findSensitive(hostile.repeat(300_000 / hostile.length), ["a a"]);
    }
    findSensitive("\u0002".repeat(300_000), ["-".repeat(99)]);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("treats terms as text, not as patterns", () => {
    expect(found("a.b axb", ["a.b"])).toEqual(["a.b"]);
  });

  it("merges overlapping matches", () => {
    expect(found("rivera@school.edu", ["Rivera", "school"])).toEqual(["rivera@school.edu"]);
  });
});

describe("parseTerms", () => {
  it("splits on commas, semicolons and newlines, dropping blanks, duplicates and single letters", () => {
    expect(parseTerms("Jordan Rivera, h4x0r; Sam\n\nx\nh4x0r")).toEqual([
      "Jordan Rivera",
      "h4x0r",
      "Sam",
    ]);
  });

  it("refuses a list it cannot use in full instead of dropping names silently", () => {
    expect(() => parseTerms("Jordan ".repeat(20))).toThrow(/own line/);
    expect(() => parseTerms(Array.from({ length: 201 }, (_, i) => `name${i}`).join("\n"))).toThrow(
      /at most 200/,
    );
  });
});
