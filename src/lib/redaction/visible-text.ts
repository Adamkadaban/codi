import type { Box, PageText } from "./pdf-engine.ts";

interface Picture {
  data: Uint8Array;
  width: number;
  height: number;
}

const CHANNELS = 4;
/** Out of 255. Fainter text, such as white on almost white, can't be noticed when looking through a page. */
const NOTICEABLE = 24;
/** Even thin letters fill more of their box than this. Less is the edge of a neighbor. */
const MIN_SHARE = 0.05;

/** In pixels. */
const THIN = 4;
/** With less of a letter for itself, it can't be told whether it is visible or one on top of it. */
const MIN_OWN_SHARE = 0.5;
const MOSTLY = 0.5;
/** Letters this much taller than most, as in a watermark, don't make the text around them ambiguous. */
const HUGE = 3;

/**
 * Finds the letters that can't be seen, by comparing a page with and without its text. A PDF can hold text under a
 * black box, in white, or beside the page. The team would never notice it, but everyone could copy it. Where letters
 * lie on top of each other, one may hide the other, so neither counts as visible; the picture still shows what is.
 */
export function findHidden(
  { text, boxes }: PageText,
  withText: Picture,
  withoutText: Picture,
  scale: number,
): Set<Box> {
  const isShared = coverage(distinctLetters(text, boxes), withText, scale);
  const own = sumUp(withText, (at) => !isShared(at));
  const changed = sumUp(
    withText,
    (at) => !isShared(at) && differs(withText.data, withoutText.data, at),
  );
  const isHidden = (box: Box) => {
    const pixels = pixelsOf(box, withText, scale);
    const size = (pixels.right - pixels.left) * (pixels.bottom - pixels.top);
    const ownSize = totalIn(own, pixels, withText);
    if (size === 0 || ownSize < size * MIN_OWN_SHARE) return true;
    return totalIn(changed, pixels, withText) < Math.max(1, ownSize * MIN_SHARE);
  };
  return new Set(
    wordsOf(text, boxes).flatMap((word) => {
      const hidden = word.filter(isHidden);
      // The rest of a word that something covers is no use to readers, but may still give it away.
      return hidden.length >= word.length * MOSTLY ? word : hidden;
    }),
  );
}

function wordsOf(text: string, boxes: (Box | null)[]): Box[][] {
  const words: Box[][] = [[]];
  boxes.forEach((box, index) => {
    if (box && text[index].trim() !== "") words.at(-1)!.push(box);
    else words.push([]);
  });
  return words;
}

/** Drops hidden letters, and keeps the space between the others. */
export function withoutHidden<T extends PageText>(content: T, hidden: Set<Box>): T {
  let text = "";
  const boxes: (Box | null)[] = [];
  content.boxes.forEach((box, index) => {
    if (box && hidden.has(box)) return;
    text += content.text[index];
    boxes.push(box);
  });
  return { ...content, text, boxes };
}

/**
 * The space that each letter takes. Leaves out huge letters, and repeated ones: some programs draw a letter twice to
 * make it bold. Letters that follow each other may touch, as in slanted text, or share one box, as in "fi".
 */
function distinctLetters(text: string, boxes: (Box | null)[]): Box[] {
  const drawn = boxes.flatMap((box, index) =>
    box && text[index].trim() !== "" ? [{ box, letter: text[index] }] : [],
  );
  const heights = drawn.map(({ box }) => box.bottom - box.top).sort((a, b) => a - b);
  const limit = (heights[Math.floor(heights.length / 2)] ?? 0) * HUGE;
  const seen = new Set<string>();
  const letters: Box[] = [];
  let before: Box | null = null;
  for (const { box, letter } of drawn) {
    const x = Math.round(box.left);
    const y = Math.round(box.top);
    const near = [-1, 0, 1].flatMap((dx) =>
      [-1, 0, 1].map((dy) => `${letter} ${x + dx} ${y + dy}`),
    );
    const isRepeated = near.some((key) => seen.has(key));
    seen.add(`${letter} ${x} ${y}`);
    if (!isRepeated && box.bottom - box.top <= limit) letters.push(withoutStartOf(box, before));
    before = box;
  }
  return letters;
}

/** Cuts off what the letter before it on the same line already takes. */
function withoutStartOf(box: Box, before: Box | null): Box {
  const middle = (box.top + box.bottom) / 2;
  const isNext =
    before && box.left >= before.left && middle >= before.top && middle <= before.bottom;
  if (!isNext) return box;
  return { ...box, left: Math.min(box.right, Math.max(box.left, before.right)) };
}

/** Tells for each pixel whether more than one letter covers it. */
function coverage(letters: Box[], picture: Picture, scale: number): (at: number) => boolean {
  const { width, height } = picture;
  const counts = new Int32Array((width + 1) * (height + 1));
  for (const box of letters) {
    const left = Math.min(width, Math.max(0, Math.round(box.left * scale)));
    const right = Math.min(width, Math.max(0, Math.round(box.right * scale)));
    const top = Math.min(height, Math.max(0, Math.round(box.top * scale)));
    const bottom = Math.min(height, Math.max(0, Math.round(box.bottom * scale)));
    if (right <= left || bottom <= top) continue;
    counts[top * (width + 1) + left] += 1;
    counts[top * (width + 1) + right] -= 1;
    counts[bottom * (width + 1) + left] -= 1;
    counts[bottom * (width + 1) + right] += 1;
  }
  for (let y = 0; y <= height; y++) {
    for (let x = 0; x <= width; x++) {
      const at = y * (width + 1) + x;
      const above = y > 0 ? counts[at - width - 1] : 0;
      const before = x > 0 ? counts[at - 1] : 0;
      const both = x > 0 && y > 0 ? counts[at - width - 2] : 0;
      counts[at] += above + before - both;
    }
  }
  return (at) => counts[at + Math.floor(at / width)] > 1;
}

function differs(a: Uint8Array, b: Uint8Array, pixel: number): boolean {
  const at = pixel * CHANNELS;
  return [0, 1, 2].some((channel) => Math.abs(a[at + channel] - b[at + channel]) >= NOTICEABLE);
}

/**
 * For each pixel, how many above and to the left of it count. With that, counting them in a box takes the same time
 * for any size, so a file full of huge letters can't take forever.
 */
function sumUp({ width, height }: Picture, counts: (pixel: number) => boolean): Uint32Array {
  const sums = new Uint32Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      if (counts(y * width + x)) row += 1;
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row;
    }
  }
  return sums;
}

function totalIn(sums: Uint32Array, { left, right, top, bottom }: Box, { width }: Picture): number {
  const until = (x: number, y: number) => sums[y * (width + 1) + x];
  return until(right, bottom) - until(left, bottom) - until(right, top) + until(left, top);
}

/** The whole pixels that a box touches, and those around it if it is so thin that rounding could miss the letter. */
function pixelsOf(box: Box, { width, height }: Picture, scale: number): Box {
  const margin = (size: number) => (size * scale < THIN ? 1 : 0);
  const x = margin(box.right - box.left);
  const y = margin(box.bottom - box.top);
  const within = (value: number, limit: number) => Math.min(limit, Math.max(0, value));
  return {
    left: within(Math.floor(box.left * scale) - x, width),
    right: within(Math.ceil(box.right * scale) + x, width),
    top: within(Math.floor(box.top * scale) - y, height),
    bottom: within(Math.ceil(box.bottom * scale) + y, height),
  };
}
