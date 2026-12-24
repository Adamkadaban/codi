import { pointOn, type Image, type Line } from "../ocr/image.ts";
import type { TextLine, TextReader } from "../ocr/reader.ts";
import type { Box, PageText } from "./pdf-engine.ts";

export interface PictureText {
  /** Text that can only be seen, such as in a screenshot. */
  added: PageText;
  /** Text that the file's own text layer also has, read again because that layer may be wrong. */
  known: PageText;
  /** Whether several lines were too small or blurry to read reliably. */
  isUnclear: boolean;
}

/** Below this, what was recognized is more likely noise than text. */
const LEGIBLE = 0.5;
const CLEAR = 0.75;
/** Logos, icons and dotted lines give a few bad readings on any page. */
const WORD = /[\p{L}\p{N}]{3}/u;
const MIN_UNCLEAR_LINES = 5;

const KNOWN_SHARE = 0.5;
/** The recognizer wants some space around a line; the letters fill about this much of it. */
const GLYPH_HEIGHT = 0.8;
/** The recognizer only knows roughly where a character is, so boxes reach this far into its neighbors. */
const POSITION_SLACK = 0.4;
/** Fonts without a usable character map give replacement and private-use characters instead of text. */
const UNREADABLE = /[\ufffd\ue000-\uf8ff]/g;
const MAX_UNREADABLE_SHARE = 0.1;

/**
 * Reads the text visible on a rendered page. On a page without pictures, lines that the text layer already
 * covers are skipped to save time.
 */
export async function readPicture(
  image: Image,
  scale: number,
  layer: PageText,
  hasImages: boolean,
  reader: TextReader,
): Promise<PictureText> {
  const unreadable = layer.text.match(UNREADABLE)?.length ?? 0;
  const isUsable = unreadable <= layer.text.length * MAX_UNREADABLE_SHARE;
  const letters = layer.boxes.filter(
    (box, index): box is Box => box !== null && layer.text[index].trim() !== "",
  );
  const isKnown = (line: Line) => isUsable && shareCovered(line, letters, scale) >= KNOWN_SHARE;

  const all = await reader.read(image, (line) => !hasImages && isKnown(line));
  const lines = all.filter(({ confidence }) => confidence >= LEGIBLE);
  const unclear = all.filter(
    ({ line, text, confidence }) => confidence < CLEAR && WORD.test(text) && !isKnown(line),
  );
  return {
    added: toPageText(
      lines.filter(({ line }) => !isKnown(line)),
      scale,
    ),
    known: toPageText(
      lines.filter(({ line }) => isKnown(line)),
      scale,
    ),
    isUnclear: unclear.length >= MIN_UNCLEAR_LINES,
  };
}

/** The part of a line's length over which the text layer has letters. */
function shareCovered(line: Line, letters: Box[], scale: number): number {
  let covered = 0;
  for (const { left, right, top, bottom } of letters) {
    const dx = ((left + right) / 2) * scale - line.center.x;
    const dy = ((top + bottom) / 2) * scale - line.center.y;
    const forward = dx * line.along.x + dy * line.along.y;
    const down = dy * line.along.x - dx * line.along.y;
    if (Math.abs(forward) > line.length / 2 || Math.abs(down) > line.thickness / 2) continue;
    covered += Math.abs((right - left) * line.along.x) + Math.abs((bottom - top) * line.along.y);
  }
  return (covered * scale) / line.length;
}

function toPageText(lines: TextLine[], scale: number): PageText {
  const boxes: (Box | null)[] = [];
  for (const { line, positions } of lines) {
    for (const { start, end } of positions) boxes.push(boxAround(line, start, end, scale));
    boxes.push(null); // the line break
  }
  return { text: lines.map(({ text }) => `${text}\n`).join(""), boxes };
}

/** The upright box, in page points, around part of a line that may be tilted. */
function boxAround(line: Line, start: number, end: number, scale: number): Box {
  const down = (line.thickness * GLYPH_HEIGHT) / 2;
  const slack = (end - start) * POSITION_SLACK;
  const corners = [start - slack, end + slack].flatMap((position) => {
    const forward = (position - 0.5) * line.length;
    return [pointOn(line, forward, -down), pointOn(line, forward, down)];
  });
  const xs = corners.map(({ x }) => x / scale);
  const ys = corners.map(({ y }) => y / scale);
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
}
