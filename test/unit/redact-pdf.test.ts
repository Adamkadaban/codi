import { PDFDocument, degrees, rgb, type PDFPage } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { RedactionError } from "@/lib/errors";
import { DEVELOPMENT_MODELS, fetchModels } from "@/lib/ocr/models";
import { TextReader } from "@/lib/ocr/reader";
import { blackOut } from "@/lib/redaction/black-out";
import { editPages } from "@/lib/redaction/edit";
import { readPages, textOf } from "@/lib/redaction/page-file";
import { redactPdf } from "@/lib/redaction/pdf";
import { openPdf, readPageText, type Box } from "@/lib/redaction/pdf-engine";
import { redactInWorker } from "@/lib/redaction/redact-in-worker";
import { wordsOf } from "@/lib/redaction/words";

import { makePdf, makeScan } from "../support/documents";

const reader = await TextReader.open(await fetchModels(DEVELOPMENT_MODELS));
const redact = (input: Buffer, terms: string[]) => redactPdf(input, terms, reader);

async function inspect(data: Buffer) {
  const document = await openPdf(data);
  const page = document.getPage(0);
  const { width, height, data: pixels } = await page.render({ scale: 1, render: "bitmap" });
  const pixel = (x: number, y: number) => [
    ...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 3),
  ];
  return {
    text: readPageText(page).text,
    author: document.getMetaText("Author"),
    width,
    height,
    pixel,
  };
}

describe("redactInWorker", () => {
  it("returns the same result from a separate process", async () => {
    const source = await makePdf("Report", ["jordan@school.edu"]);
    const { data, redactionCount } = await redactInWorker(source, []);
    expect(redactionCount).toBe(1);
    expect((await inspect(data)).text).toContain("[redacted]");
  });

  it("passes on what is wrong with a file, and gives up when time runs out", async () => {
    await expect(redactInWorker(Buffer.from("%PDF-1.7 nonsense"), [])).rejects.toThrow(
      /could not be opened/,
    );
    await expect(redactInWorker(await makePdf("Report", []), [], { timeoutMs: 1 })).rejects.toThrow(
      /could not be processed/,
    );
  });
});

describe("redactPdf", () => {
  it("paints over sensitive text, removes it from the text layer, and keeps figures", async () => {
    const source = await makePdf("Globals report", [
      "jordan@school.edu wrote this",
      "SQL injection in the login form",
    ]);
    const { data, redactionCount } = await redact(source, []);
    const result = await inspect(data);

    expect(redactionCount).toBe(1);
    expect(result.text).toContain("SQL injection in the login form");
    expect(result.text).toContain("[redacted] wrote this");
    expect(result.text).not.toContain("jordan");
    expect(data.includes("jordan@school.edu")).toBe(false);
    expect(result.author).toBeNull();

    const [r, g, b] = result.pixel(70, 792 - 684);
    expect(Math.max(r, g, b)).toBeLessThan(30);
    const [figureRed, figureGreen] = result.pixel(150, 792 - 150);
    expect(figureGreen).toBeGreaterThan(120);
    expect(figureRed).toBeLessThan(40);
  });

  it.each([
    [["Written by Alexan-", "der who found it"], ["Alexander"], /alexan|der who/i],
    [["Call me on 555-123-", "4567", "Findings"], [], /555|4567/],
    [["(555)", "123-4567", "Findings"], [], /555|4567/],
    [["SSN is 123-45-", "6789", "Findings"], [], /123|6789/],
    [["Critical", "jordan@school.", "edu for help"], [], /jordan|school/],
    [["jordan.rivera@scho", "ol.edu"], [], /jordan|ol\.edu/],
    [["Montgom", "ery"], ["Montgomery"], /montgom|ery/i],
    [["Found by O\u00b4Brien"], ["O'Brien"], /brien/i],
  ])("removes what real PDF layout splits: %j", async (lines, terms, leaked) => {
    const { data, redactionCount } = await redact(await makePdf("Report", lines), terms);
    expect(redactionCount).toBe(1);
    expect((await inspect(data)).text).not.toMatch(leaked);
  });

  it("covers the right spot on a rotated page", async () => {
    const source = await PDFDocument.load(await makePdf("Report", ["jordan@school.edu"]));
    source.getPage(0).setRotation(degrees(90));
    const { data } = await redact(Buffer.from(await source.save()), []);
    const result = await inspect(data);
    expect([result.width, result.height]).toEqual([792, 612]);
    expect(Math.max(...result.pixel(684, 70))).toBeLessThan(30);
  });

  it("keeps every page and handles text outside Latin-1", async () => {
    const { data } = await redact(await makePdf("Report", ["Findings"], { pages: 3 }), ["Žižek"]);
    expect((await PDFDocument.load(data)).getPageCount()).toBe(3);
  });

  it.each([0, 3, 90, 180])(
    "blacks out personal data in a picture turned by %i degrees",
    async (angle) => {
      const scan = await makeScan(
        ["Found by Maya Okonkwo", "mail jordan@school.edu", "SQL injection in the login form"],
        { angle },
      );
      const { data, redactionCount } = await redact(scan, ["Maya Okonkwo"]);
      expect(redactionCount).toBe(2);
      expect((await inspect(data)).text).toMatch(/SQL injection in the login form/i);

      const page = (await openPdf(data)).getPage(0);
      const visible = await reader.read(await page.render({ scale: 200 / 72, render: "bitmap" }));
      const seen = visible.map(({ text }) => text).join("\n");
      expect(seen).toMatch(/SQL injection/i);
      expect(seen).not.toMatch(/maya|okonkwo|jordan|school/i);
    },
  );

  it("removes all of what a picture shows when its text layer is only partly right", async () => {
    const scan = await makeScan(["Mail: jane.smith@acme.edu", "By Mary Johnson Lee"], {
      layer: ["Mail: jane.smith\u00a9acme.edu", "By Mory Johnson Lee"],
    });
    const { data } = await redact(scan, ["Smith", "Johnson", "Mary Johnson Lee"]);
    const page = (await openPdf(data)).getPage(0);
    const visible = await reader.read(await page.render({ scale: 200 / 72, render: "bitmap" }));
    const left = [...visible.map(({ text }) => text), readPageText(page).text].join("\n");
    expect(left).toContain("Mail");
    expect(left).not.toMatch(/jane|acme|m[ao]ry|lee/i);
  });

  it("names the pages with text it could not read", async () => {
    const lines = Array.from({ length: 20 }, (_, row) => `administrator:Winter2023 on host ${row}`);
    expect((await redact(await makeScan(lines, { size: 4 }), [])).unclearPages).toEqual([1]);
    expect((await redact(await makeScan(lines), [])).unclearPages).toEqual([]);
  });

  it("drops text that nobody can see, so that a team can't share it without knowing", async () => {
    const draw = async (add: (page: PDFPage) => void) => {
      const document = await PDFDocument.load(await makePdf("Report", ["Visible finding"]));
      add(document.getPage(0));
      return redact(Buffer.from(await document.save()), []);
    };
    const at = { x: 50, y: 400, size: 12 };
    const cover = { x: 45, y: 395, width: 200, height: 20, color: rgb(0, 0, 0) };
    const hidden: ((page: PDFPage) => void)[] = [
      (page) => {
        page.drawText("Password Zebra", at);
        page.drawRectangle(cover);
      },
      (page) => page.drawText("Password Zebra", { ...at, color: rgb(1, 1, 1) }),
      (page) => page.drawText("Password Zebra", { ...at, y: -50 }),
      (page) => {
        page.drawText("Password Zebra", { ...at, y: 20 });
        page.setCropBox(0, 300, 612, 492);
      },
    ];
    for (const add of hidden) {
      const { data, layout } = await draw(add);
      expect(textOf(layout)).toContain("Visible finding");
      expect(textOf(layout)).not.toMatch(/password|zebra/i);
      expect((await inspect(data)).text).not.toMatch(/password|zebra/i);
    }
    const replaced = await draw((page) => {
      page.drawText("Password Zebra", at);
      page.drawRectangle({ ...cover, color: rgb(1, 1, 1) });
      page.drawText("Client account", at);
    });
    expect(textOf(replaced.layout)).not.toMatch(/password|zebra/i);
    expect(textOf(replaced.layout)).toContain("Client account");
    const labeled = await draw((page) => {
      page.drawText("Our tester Jordana Riverstone wrote this", at);
      page.drawRectangle({ ...cover, width: 260 });
      page.drawText("REDACTED", { ...at, x: 110, size: 10, color: rgb(1, 1, 1) });
    });
    expect(textOf(labeled.layout)).not.toMatch(/our|tester|jordana|riverstone|wrote/i);
    const fragments = await draw((page) => {
      page.drawText("Jordana Riverstone", { ...at, size: 20 });
      page.drawRectangle({ ...cover, height: 26 });
      page.drawText("REDACTED", { ...at, x: 60, y: 404, size: 8, color: rgb(1, 1, 1) });
    });
    expect(textOf(fragments.layout)).toMatch(/^[^]*Visible finding\s*(REDACTED)?\s*$/);
    const bold = await draw((page) => {
      page.drawText("Drawn twice", at);
      page.drawText("Drawn twice", { ...at, x: at.x + 0.3 });
    });
    expect(textOf(bold.layout)).toContain("Drawn twice");
    const light = await draw((page) => {
      page.drawRectangle(cover);
      page.drawText("White on black", { ...at, color: rgb(1, 1, 1) });
    });
    expect(textOf(light.layout)).toContain("White on black");
  });

  it("still finds a faint name that the team adds later", async () => {
    const document = await PDFDocument.load(await makePdf("Report", ["Findings"]));
    const shade = rgb(0.97, 0.97, 0.97);
    const page = document.getPage(0);
    page.drawText("Prepared for the client in May by", { x: 50, y: 400, size: 12 });
    page.drawText("Jordan Rivera", { x: 240, y: 400, size: 7, color: shade });
    const { data, layout } = await redact(Buffer.from(await document.save()), []);
    expect(textOf(layout)).not.toContain("Jordan");
    const edited = await editPages({ data, layout }, { terms: ["Jordan Rivera"], areas: [] });
    expect(edited).toMatchObject({ addedCount: 1, missedTerms: [] });
  });

  it("finds names that hidden letters interrupt", async () => {
    const document = await PDFDocument.load(await makePdf("Report", ["Findings"]));
    const page = document.getPage(0);
    page.drawText("Jordan", { x: 50, y: 400, size: 12 });
    page.drawText("qq", { x: 88.5, y: 400, size: 12, color: rgb(1, 1, 1) });
    page.drawText("Rivera", { x: 102, y: 400, size: 12 });
    const { layout } = await redact(Buffer.from(await document.save()), ["Jordan Rivera"]);
    expect(textOf(layout)).not.toMatch(/jordan|rivera/i);
  });

  it("blacks out names that are legible but too faint to keep as text", async () => {
    const document = await PDFDocument.load(await makePdf("Report", ["Findings"]));
    const shade = rgb(0.94, 0.94, 0.94);
    document.getPage(0).drawText("jordan@school.edu", { x: 50, y: 400, size: 12, color: shade });
    const { redactionCount } = await redact(Buffer.from(await document.save()), []);
    expect(redactionCount).toBe(1);
  });

  it("finds text inside form fields and comments", async () => {
    const document = await PDFDocument.load(await makePdf("Report", ["Findings"]));
    const field = document.getForm().createTextField("author");
    field.setText("jordan@school.edu");
    field.addToPage(document.getPage(0), { x: 50, y: 400, width: 300, height: 30 });
    const { data, redactionCount } = await redact(Buffer.from(await document.save()), []);
    expect(redactionCount).toBe(1);
    expect((await inspect(data)).text).not.toContain("jordan");
  });

  it("refuses a small file that unpacks to more text than fits in memory", async () => {
    const document = await PDFDocument.create();
    const page = document.addPage();
    const row = "a".repeat(1500);
    page.drawText(`${row}\n`.repeat(800), { x: 0, y: 830, size: 0.5, lineHeight: 1 });
    const file = Buffer.from(await document.save());
    expect(file.length).toBeLessThan(20_000);
    await expect(redact(file, [])).rejects.toThrow(/far more text/);
  });

  it("explains when a file cannot be opened", async () => {
    await expect(redact(Buffer.from("%PDF-1.7 nonsense"), [])).rejects.toThrow(RedactionError);
  });
});

describe("editPages", () => {
  const visibleText = async (data: Buffer, page = 0) => {
    const opened = (await openPdf(data)).getPage(page);
    const lines = await reader.read(await opened.render({ scale: 200 / 72, render: "bitmap" }));
    return [...lines.map(({ text }) => text), readPageText(opened).text].join("\n");
  };

  it("blacks out a name wherever it is, in text and in pictures", async () => {
    for (const source of [
      await makePdf("Report", ["Written by Maya Okonkwo", "SQL injection"], { pages: 2 }),
      await makeScan(["Written by Maya Okonkwo", "SQL injection"]),
    ]) {
      const redacted = await redact(source, []);
      const edited = await editPages(redacted, { areas: [], terms: ["Maya Okonkwo"] });
      expect(edited.addedCount).toBe(redacted.layout.length);
      const text = await visibleText(edited.data, redacted.layout.length - 1);
      expect(text).toMatch(/SQL injection/i);
      expect(text).not.toMatch(/maya|okonkwo/i);
      expect(textOf(edited.layout)).not.toMatch(/maya|okonkwo/i);
    }
  });

  it("blacks out a drawn area and leaves other pages exactly as they were", async () => {
    const redacted = await redact(
      await makePdf("Report", ["Room 4021", "SQL injection"], { pages: 2 }),
      [],
    );
    const word = wordsOf(redacted.layout[1]).find(({ text }) => text === "4021")!;
    const edited = await editPages(redacted, { areas: [{ page: 2, ...word }], terms: [] });
    expect(await visibleText(edited.data, 1)).not.toContain("4021");
    expect(await visibleText(edited.data, 1)).toContain("Room");
    expect(await visibleText(edited.data, 0)).toContain("4021");
    expect(readPages(edited)[0].jpeg).toEqual(readPages(redacted)[0].jpeg);
    expect(wordsOf(edited.layout[1]).map(({ text }) => text)).not.toContain("4021");
  });

  it("removes text that an area only partly covers", async () => {
    const redacted = await redact(await makePdf("Report", ["Room 4021 open"]), []);
    const word = wordsOf(redacted.layout[0]).find(({ text }) => text === "4021")!;
    const middle = (word.top + word.bottom) / 2;
    for (const area of [
      { ...word, bottom: middle - 1 },
      { ...word, top: middle + 1 },
    ]) {
      const { data, layout } = await editPages(redacted, {
        areas: [{ page: 1, ...area }],
        terms: [],
      });
      expect(textOf(layout)).not.toMatch(/[4021]/);
      expect(await visibleText(data)).not.toMatch(/4021/);
      expect(textOf(layout)).toMatch(/Room.*open/);
    }
  });

  it("leaves no text behind that the paint around an area hides", () => {
    const box = (left: number, right: number): Box => ({ left, right, top: 0, bottom: 10 });
    const own = { kind: "layer" as const, text: "78", boxes: [box(0, 10), box(10, 20)] };
    const recognized = { kind: "reread" as const, text: "78", boxes: [box(-4, 18), box(12, 24)] };
    const { texts } = blackOut([own, recognized], [], [box(0, 8)]);
    expect(texts[0].text).toBe("[redacted]");
  });

  it("keeps text that can still be read below the edge of an area", async () => {
    const redacted = await redact(await makePdf("Report", ["Room 4021 open"]), []);
    const word = wordsOf(redacted.layout[0]).find(({ text }) => text === "4021")!;
    const area = { page: 1, ...word, top: word.bottom, bottom: word.bottom + 30 };
    const { layout } = await editPages(redacted, { areas: [area], terms: [] });
    expect(textOf(layout)).toContain("4021");
  });

  it("finds a name in a scan whose text layer spells it wrong", async () => {
    const scan = await makeScan(["By Maya Okonkwo today"], { layer: ["By Maya 0k0nkw0 today"] });
    const redacted = await redact(scan, []);
    const edited = await editPages(redacted, { areas: [], terms: ["Okonkwo", "Rivera"] });
    expect(edited).toMatchObject({ addedCount: 1, missedTerms: ["Rivera"] });
    expect(await visibleText(edited.data)).toMatch(/maya/i);
    expect(await visibleText(edited.data)).not.toMatch(/[o0]k[o0]nkw/i);
  });

  it("survives areas outside the page", async () => {
    const redacted = await redact(await makePdf("Report", ["Findings"]), []);
    const areas = [
      { page: 1, left: -50, top: -50, right: 9999, bottom: 20 },
      { page: 1, left: 400, top: 400, right: 300, bottom: 300 },
      { page: 7, left: 0, top: 0, right: 10, bottom: 10 },
    ];
    const edited = await editPages(redacted, { areas, terms: [] });
    expect(await visibleText(edited.data)).toContain("Findings");
  });
});
