import { describe, expect, it } from "vitest";

import { findSensitiveInPicture } from "@/lib/redaction/sensitive-in-picture";

function redact(text: string, terms: string[] = []): string {
  return findSensitiveInPicture(text, terms).reduceRight(
    (result, { start, end }) => `${result.slice(0, start)}[]${result.slice(end)}`,
    text,
  );
}

describe("findSensitiveInPicture", () => {
  it.each([
    ["a letter lost", "2 Olivia Ilingworth admin", "Olivia Illingworth", "2 [] admin"],
    ["lookalikes", "by 0livia lllingworth", "Olivia Illingworth", "by []"],
    ["a lost sign", "(eokonkwo42kali)-[~]", "eokonkwo42", "([]kali)-[~]"],
    ["Kali's sign", "(mrahman84\u2464kali)-[~]", "mrahman84", "([]\u2464kali)-[~]"],
    ["an underscore", "mail: mensah kofi@school.edu", "Kofi Mensah", "mail: []"],
    ["a lost @", "mail: oliviaaridgeview.edu", "Olivia Ibarra", "mail: []"],
    ["an accent for @", "to jordan\u00eagmail.com now", "x1", "to [] now"],
    ["a lost dot", "to jordan@cs ridgeview edu now", "x1", "to [] now"],
    ["letters for digits", "call (582)'288-71O0 now", "x1", "call [] now"],
  ])("tolerates %s", (_mistake, text, term, expected) => {
    expect(redact(text, [term])).toBe(expected);
  });

  it.each([
    "10.0.17.10 445/tcp open STATE SERVICE 192.168.100.200 3389",
    "CVE-2021-34527 8443 2023-01-12 10:42:31.123",
    "root@dc01:~# curl http://example.com/login",
  ])("leaves ordinary output alone: %s", (text) => {
    expect(redact(text, ["Daniel Reyes", "Lakeshore State University"])).toBe(text);
  });

  it("stays fast on hostile text with as many names as allowed", () => {
    const terms = Array.from({ length: 200 }, (_, index) => `Firstname${index} Lastname${index}`);
    const started = process.cpuUsage();
    for (const text of ["aa@".repeat(3000), "a@b c. d ".repeat(900), "123 456 ".repeat(1000)]) {
      findSensitiveInPicture(text, terms);
    }
    expect(process.cpuUsage(started).user / 1e6).toBeLessThan(10);
  });
});
