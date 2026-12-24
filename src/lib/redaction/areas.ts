import type { Box, PageText } from "./pdf-engine.ts";
import type { TextRange } from "./sensitive.ts";

const PADDING_POINTS = 1.5;
/** With less than this painted over, a character can usually still be read, so it also stays in the text. */
export const HIDDEN_SHARE = 0.4;
export const REPLACEMENT = "[redacted]";

/** Pixels to paint on, with any number of bytes each. */
export interface Canvas {
  data: Uint8Array;
  width: number;
  height: number;
  channels: number;
}

/** Returns what to paint over for each range: one box per line it runs across. */
export function areasOf({ boxes }: PageText, ranges: TextRange[]): Box[][] {
  return ranges
    .map(({ start, end }) => lineBoxes(boxes.slice(start, end)))
    .filter((area) => area.length > 0);
}

/** Whatever is painted over must also leave the text, whichever way it was found. */
export function rangesUnder(
  { text, boxes }: PageText,
  areas: Box[],
  hiddenShare = HIDDEN_SHARE,
): TextRange[] {
  const isBlank = (index: number) => text[index].trim() === "";
  const ranges: TextRange[] = [];
  boxes.forEach((box, index) => {
    // A space next to something hidden stays, or the words around it would run together.
    if (!box || isBlank(index) || !isUnder(box, areas, hiddenShare)) return;
    const last = ranges.at(-1);
    const isGap = (between: Box | null, offset: number) =>
      between === null || (isBlank(last!.end + offset) && isUnder(between, areas, hiddenShare));
    if (last && boxes.slice(last.end, index).every(isGap)) {
      last.end = index + 1;
    } else {
      ranges.push({ start: index, end: index + 1 });
    }
  });
  return ranges;
}

/** Whether `areas` hide enough of `box` that it can't be relied on to stay readable. */
export function isUnder(box: Box, areas: Box[], hiddenShare = HIDDEN_SHARE): boolean {
  let hidden = 0;
  for (const { left, right, top, bottom } of areas) {
    hidden += overlap(box.left, box.right, left, right) * overlap(box.top, box.bottom, top, bottom);
  }
  return hidden >= hiddenShare;
}

/** The part of the first stretch that lies within the second. */
function overlap(start: number, end: number, from: number, to: number): number {
  if (end <= start) return start >= from && start <= to ? 1 : 0;
  return Math.max(0, Math.min(end, to) - Math.max(start, from)) / (end - start);
}

/** Letters can reach a little beyond their boxes. */
export function padded({ left, right, top, bottom }: Box): Box {
  return {
    left: left - PADDING_POINTS,
    right: right + PADDING_POINTS,
    top: top - PADDING_POINTS,
    bottom: bottom + PADDING_POINTS,
  };
}

/** Replaces ranges with a marker that keeps the position of what it replaces. Expects them sorted. */
export function withoutRanges({ text, boxes }: PageText, ranges: TextRange[]): PageText {
  let keptText = "";
  const keptBoxes: (Box | null)[] = [];
  let position = 0;
  for (const { start, end } of ranges) {
    keptText += text.slice(position, start) + REPLACEMENT;
    const place = boxes.slice(start, end).find((box) => box !== null);
    keptBoxes.push(
      ...boxes.slice(position, start),
      place ? { ...place } : null, // the marker is not the letter that was there
      ...Array.from({ length: REPLACEMENT.length - 1 }, () => null),
    );
    position = end;
  }
  return {
    text: keptText + text.slice(position),
    boxes: [...keptBoxes, ...boxes.slice(position)],
  };
}

export function paintBlack(
  { data, width, height, channels }: Canvas,
  box: Box,
  scale: number,
): void {
  const left = Math.max(0, Math.floor(box.left * scale));
  const right = Math.min(width, Math.ceil(box.right * scale));
  const top = Math.max(0, Math.floor(box.top * scale));
  const bottom = Math.min(height, Math.ceil(box.bottom * scale));
  if (right <= left) return;
  const row = new Uint8Array((right - left) * channels);
  if (channels === 4) for (let alpha = 3; alpha < row.length; alpha += 4) row[alpha] = 255;
  for (let y = top; y < bottom; y++) data.set(row, (y * width + left) * channels);
}

/** Joins character boxes on the same line so gaps between letters are covered too. */
function lineBoxes(boxes: (Box | null)[]): Box[] {
  const lines: Box[] = [];
  for (const box of boxes) {
    if (!box) continue;
    const line = lines.at(-1);
    const middle = (box.top + box.bottom) / 2;
    if (line && middle >= line.top && middle <= line.bottom && box.left >= line.left) {
      line.right = Math.max(line.right, box.right);
      line.top = Math.min(line.top, box.top);
      line.bottom = Math.max(line.bottom, box.bottom);
    } else {
      lines.push({ ...box });
    }
  }
  return lines;
}
