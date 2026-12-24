import type { PDFiumPage } from "@hyzyla/pdfium";

import { RedactionError } from "../errors.ts";
import type { TextReader } from "../ocr/reader.ts";
import { paintBlack } from "./areas.ts";
import { blackOut } from "./black-out.ts";
import { encodePage } from "./encode-page.ts";
import {
  buildPageFile,
  readableLength,
  type PageFile,
  type RecognizedText,
  type RedactedPage,
} from "./page-file.ts";
import {
  countCharacters,
  flattenPages,
  hasImages,
  hideText,
  openPdf,
  readPageText,
} from "./pdf-engine.ts";
import { readPicture } from "./picture-text.ts";
import { findHidden, withoutHidden } from "./visible-text.ts";

export interface RedactedFile extends PageFile {
  redactionCount: number;
  /** How many characters could be read before anything was blacked out. */
  originalLength: number;
  /** Numbers of the pages with text too small or blurry to search. */
  unclearPages: number[];
}

/** Called before each page with its number and how many there are. */
export type OnPage = (page: number, pageCount: number) => void;

/** Small text in screenshots can only be recognized above the resolution that is good enough to look at. */
const READING_DPI = 200;
const OUTPUT_DPI = 150;
const POINTS_PER_INCH = 72;
const MAX_PAGE_PIXELS = 12_000_000;
const MAX_PAGES = 400;
/** Several times what the longest reports have. A tiny file can claim to hold far more than fits in memory. */
const MAX_CHARACTERS = 1_000_000;

/**
 * Rebuilds a PDF from page images with sensitive text painted over, plus an invisible, already-redacted
 * text layer for search. Nothing from the original file structure survives, so nothing can be recovered.
 */
export async function redactPdf(
  input: Buffer,
  terms: string[],
  reader: TextReader,
  onPage: OnPage = () => undefined,
): Promise<RedactedFile> {
  const source = await openPdf(input).catch(() => {
    throw new RedactionError(
      "This PDF could not be opened. It may be damaged or password protected.",
    );
  });
  try {
    const pageCount = source.getPageCount();
    if (pageCount === 0) throw new RedactionError("This PDF has no pages.");
    if (pageCount > MAX_PAGES) {
      throw new RedactionError(`This PDF has more than ${MAX_PAGES} pages.`);
    }

    if (!flattenPages(source)) {
      throw new RedactionError(
        "This PDF has form fields or comments that could not be searched. Print it to a new PDF and try again.",
      );
    }

    const pages: RedactedPage[] = [];
    let redactionCount = 0;
    let originalLength = 0;
    let characters = 0;
    const unclearPages: number[] = [];
    for (const page of source.pages()) {
      onPage(page.number + 1, pageCount);
      characters += countCharacters(page);
      if (characters > MAX_CHARACTERS) {
        throw new RedactionError("This PDF has far more text than a report. Export it again.");
      }
      const result = await redactPage(page, terms, reader);
      pages.push(result.page);
      redactionCount += result.redactionCount;
      originalLength += result.originalLength;
      if (result.isUnclear) unclearPages.push(page.number + 1);
      page.close();
    }
    return { ...(await buildPageFile(pages)), redactionCount, originalLength, unclearPages };
  } finally {
    source.destroy();
  }
}

/** Copies a page without its sensitive parts. */
async function redactPage(
  page: PDFiumPage,
  terms: string[],
  reader: TextReader,
): Promise<{
  page: RedactedPage;
  redactionCount: number;
  originalLength: number;
  isUnclear: boolean;
}> {
  const { originalWidth: width, originalHeight: height } = page.getOriginalSize();
  const scale = Math.min(
    READING_DPI / POINTS_PER_INCH,
    Math.sqrt(MAX_PAGE_PIXELS / (width * height)),
  );
  const bitmap = await page.render({ scale, render: "bitmap" });
  const everything = readPageText(page);
  hideText(page);
  const withoutText = await page.render({ scale, render: "bitmap" });
  const hidden = findHidden(everything, bitmap, withoutText, scale);
  const layer = withoutHidden(everything, hidden);
  const picture = await readPicture(bitmap, scale, layer, hasImages(page), reader);

  const pictures: RecognizedText[] = [
    { ...picture.added, kind: "picture" },
    { ...picture.known, kind: "reread" },
  ];
  // Searches all of the layer, because a letter that is too faint or crowded to be kept may still be legible, and
  // then what is kept, because hidden letters may have stood in the middle of a name. A draft remembers the rest of
  // the layer for the same search when the team adds names later.
  const first = blackOut([{ ...everything, kind: "layer" }, ...pictures], terms);
  const [searched, ...others] = first.texts;
  const rest: RecognizedText[] = hidden.size > 0 ? [{ ...searched, kind: "reread" }] : [];
  const second = blackOut([withoutHidden(searched, hidden), ...others, ...rest], terms);
  const canvas = { data: bitmap.data, width: bitmap.width, height: bitmap.height, channels: 4 };
  for (const box of [...first.boxes, ...second.boxes]) paintBlack(canvas, box, scale);
  return {
    page: {
      width,
      height,
      jpeg: await encodePage(canvas, Math.round((width * OUTPUT_DPI) / POINTS_PER_INCH)),
      texts: second.texts,
    },
    redactionCount: first.count + second.count,
    originalLength: readableLength([{ texts: [{ ...layer, kind: "layer" }, ...pictures] }]),
    isUnclear: picture.isUnclear,
  };
}
