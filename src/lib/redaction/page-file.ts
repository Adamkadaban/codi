import {
  PDFDocument,
  StandardFonts,
  TextRenderingMode,
  popGraphicsState,
  pushGraphicsState,
  setTextRenderingMode,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";

import { REPLACEMENT } from "./areas.ts";
import type { Box, PageText } from "./pdf-engine.ts";

/** A redacted page: what it looks like, and what can still be read on it. */
export interface RedactedPage {
  /** In points. */
  width: number;
  height: number;
  jpeg: Buffer;
  texts: RecognizedText[];
}

/**
 * "layer" is the file's own text. "picture" was recognized in a picture, where characters can be wrong. "reread"
 * was recognized where the file also has its own text, and only serves to search again in case that is wrong.
 */
export type TextKind = "layer" | "picture" | "reread";

export interface RecognizedText extends PageText {
  kind: TextKind;
}

/** Text with its boxes as base64 of 32-bit numbers, because an object per character would fill the memory. */
export interface PackedText {
  kind: TextKind;
  text: string;
  boxes: string;
}

/** Where to find each page inside the PDF, so that it can be shown and edited without parsing the PDF. */
export interface PageLayout {
  width: number;
  height: number;
  image: { start: number; length: number };
  texts: PackedText[];
}

export interface PageFile {
  data: Buffer;
  layout: PageLayout[];
}

/** Builds a PDF from page images, with what can still be read as invisible text for search. */
export async function buildPageFile(pages: RedactedPage[]): Promise<PageFile> {
  const output = await PDFDocument.create();
  const font = await output.embedFont(StandardFonts.Helvetica);
  for (const { width, height, jpeg, texts } of pages) {
    // A copy, because pdf-lib ignores where a slice of a larger buffer begins.
    const page = output.addPage([width, height]);
    page.drawImage(await output.embedJpg(Uint8Array.from(jpeg)), { x: 0, y: 0, width, height });
    for (const text of texts) if (text.kind !== "reread") drawInvisibleText(page, font, text);
  }
  const data = Buffer.from(await output.save());
  return {
    data,
    layout: pages.map(({ width, height, jpeg, texts }) => {
      const start = data.indexOf(jpeg);
      if (start === -1) throw new Error("A page image is not stored as it is");
      return { width, height, image: { start, length: jpeg.length }, texts: texts.map(pack) };
    }),
  };
}

export function readPages({ data, layout }: PageFile): RedactedPage[] {
  return layout.map(({ width, height, image, texts }) => ({
    width,
    height,
    jpeg: data.subarray(image.start, image.start + image.length),
    texts: texts.map(unpack),
  }));
}

/** Everything that can still be read, except for second readings of the same text. */
export function textOf(pages: { texts: { kind: TextKind; text: string }[] }[]): string {
  return pages
    .flatMap(({ texts }) => texts.filter(({ kind }) => kind !== "reread").map(({ text }) => text))
    .join("\n");
}

/** Counts the characters that can still be read. */
export function readableLength(pages: Parameters<typeof textOf>[0]): number {
  return textOf(pages).replaceAll(REPLACEMENT, "").replace(/\s+/g, "").length;
}

const NUMBERS_PER_BOX = 4;

function pack({ kind, text, boxes }: RecognizedText): PackedText {
  const numbers = new Float32Array(boxes.length * NUMBERS_PER_BOX).fill(NaN);
  boxes.forEach((box, index) => {
    if (box) numbers.set([box.left, box.top, box.right, box.bottom], index * NUMBERS_PER_BOX);
  });
  return { kind, text, boxes: Buffer.from(numbers.buffer).toString("base64") };
}

export function unpack({ kind, text, boxes }: PackedText): RecognizedText {
  const numbers = new Float32Array(Uint8Array.from(Buffer.from(boxes, "base64")).buffer);
  return {
    kind,
    text,
    boxes: Array.from({ length: text.length }, (_, index) => {
      const at = index * NUMBERS_PER_BOX;
      const [left, top, right, bottom] = numbers.subarray(at, at + NUMBERS_PER_BOX);
      return Number.isNaN(left) ? null : { left, top, right, bottom };
    }),
  };
}

function drawInvisibleText(page: PDFPage, font: PDFFont, content: PageText): void {
  const encodable = new Set(font.getCharacterSet());
  page.pushOperators(pushGraphicsState(), setTextRenderingMode(TextRenderingMode.Invisible));
  for (const { text, box } of linesOf(content)) {
    const encoded = [...text]
      .map((character) => (encodable.has(character.codePointAt(0)!) ? character : "?"))
      .join("");
    const size = Math.max(1, box.bottom - box.top);
    page.drawText(encoded, { x: box.left, y: page.getHeight() - box.bottom, size, font });
  }
  page.pushOperators(popGraphicsState());
}

function* linesOf({ text, boxes }: PageText): Generator<{ text: string; box: Box }> {
  let start = 0;
  for (let end = 0; end <= text.length; end++) {
    if (end < text.length && text[end] !== "\n" && text[end] !== "\r") continue;
    const line = text.slice(start, end);
    const box = boxes.slice(start, end).find((candidate, index) => candidate && line[index].trim());
    if (line.trim() && box) yield { text: line, box };
    start = end + 1;
  }
}
