import sharp from "sharp";

import { paintBlack } from "./areas.ts";
import { blackOut, findIn } from "./black-out.ts";
import { buildPageFile, readPages, type PageFile, type RedactedPage } from "./page-file.ts";
import { encodePage } from "./encode-page.ts";
import type { Box } from "./pdf-engine.ts";

/** What a team wants removed in addition, once it has seen the redacted file. */
export interface Edits {
  /** In points from the top left corner, with pages counted from 1. */
  areas: (Box & { page: number })[];
  terms: string[];
}

export interface EditedFile extends PageFile {
  addedCount: number;
  /** Terms that were not found anywhere. */
  missedTerms: string[];
}

/**
 * Blacks out more of a redacted file. It works on the page images, because the original is gone by now;
 * pages without a change keep their image as it is.
 */
export async function editPages(file: PageFile, { areas, terms }: Edits): Promise<EditedFile> {
  let addedCount = 0;
  const before = readPages(file);
  const pages: RedactedPage[] = [];
  for (const [index, page] of before.entries()) {
    const areasHere = areas.filter((area) => area.page === index + 1);
    const { boxes, texts, count } = blackOut(page.texts, terms, areasHere);
    addedCount += count;
    pages.push(boxes.length > 0 ? { ...page, jpeg: await paintPage(page, boxes), texts } : page);
  }
  const isFound = (term: string) =>
    before.some(({ texts }) => texts.some((content) => findIn(content, [term]).length > 0));
  return {
    ...(await buildPageFile(pages)),
    addedCount,
    missedTerms: terms.filter((term) => !isFound(term)),
  };
}

async function paintPage({ jpeg, width }: RedactedPage, boxes: Box[]): Promise<Buffer> {
  const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
  const canvas = { data, width: info.width, height: info.height, channels: info.channels };
  for (const box of boxes) paintBlack(canvas, box, info.width / width);
  return encodePage(canvas);
}
