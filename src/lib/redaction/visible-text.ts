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

/**
 * Keeps only the text that can be seen, by comparing a page with and without its text. A PDF can hold text under a
 * black box, in white, or beside the page. The team would never notice it, but everyone could copy it.
 */
export function visibleText(
  { text, boxes }: PageText,
  withText: Picture,
  withoutText: Picture,
  scale: number,
): PageText {
  const changes = countChanges(withText, withoutText);
  let kept = "";
  const keptBoxes: (Box | null)[] = [];
  boxes.forEach((box, index) => {
    const isBlank = text[index].trim() === "";
    if (box && !isBlank && !isVisible(box, changes, withText, scale)) return;
    kept += text[index];
    keptBoxes.push(box);
  });
  return { text: kept, boxes: keptBoxes };
}

/**
 * For each pixel, how many pixels above and to the left of it the text changes. With that, counting them in a box
 * takes the same time for any size, so a file full of huge letters can't take forever.
 */
function countChanges(withText: Picture, { data }: Picture): Uint32Array {
  const { width, height } = withText;
  const counts = new Uint32Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * CHANNELS;
      const isChanged =
        Math.abs(withText.data[at] - data[at]) >= NOTICEABLE ||
        Math.abs(withText.data[at + 1] - data[at + 1]) >= NOTICEABLE ||
        Math.abs(withText.data[at + 2] - data[at + 2]) >= NOTICEABLE;
      if (isChanged) row += 1;
      counts[(y + 1) * (width + 1) + x + 1] = counts[y * (width + 1) + x + 1] + row;
    }
  }
  return counts;
}

function isVisible(
  box: Box,
  changes: Uint32Array,
  { width, height }: Picture,
  scale: number,
): boolean {
  const left = Math.max(0, Math.floor(box.left * scale));
  const right = Math.min(width, Math.ceil(box.right * scale));
  const top = Math.max(0, Math.floor(box.top * scale));
  const bottom = Math.min(height, Math.ceil(box.bottom * scale));
  if (right <= left || bottom <= top) return false;
  const until = (x: number, y: number) => changes[y * (width + 1) + x];
  const changed = until(right, bottom) - until(left, bottom) - until(right, top) + until(left, top);
  return changed >= Math.max(1, (right - left) * (bottom - top) * MIN_SHARE);
}
