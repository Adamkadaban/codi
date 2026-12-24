import type { Box } from "@/lib/redaction/pdf-engine";
import type { Word } from "@/lib/redaction/words";

export interface PageView {
  width: number;
  height: number;
  words: Word[];
}

/** Something the team wants to black out, before it is final. */
export type NewMark =
  | { kind: "area"; page: number; box: Box }
  | { kind: "word"; page: number; box: Box; text: string }
  | { kind: "term"; term: string };
export type Mark = NewMark & { id: number };
export type AreaMark = Extract<Mark, { kind: "area" }>;

export interface PlacedBox {
  page: number;
  box: Box;
}

/** Finds a name on every page, as a preview of what the server will black out. */
export function findTerm(pages: PageView[], term: string): PlacedBox[] {
  const wanted = term.split(/\s+/).map(plain).filter(Boolean);
  if (wanted.length === 0) return [];
  return pages.flatMap(({ words }, index) =>
    words.flatMap((_, start) => {
      const run = words.slice(start, start + wanted.length);
      const matches =
        run.length === wanted.length && run.every(({ text }, at) => plain(text) === wanted[at]);
      return matches ? joinLines(run).map((box) => ({ page: index + 1, box })) : [];
    }),
  );
}

/** Covers the gaps between words that stand next to each other. */
function joinLines(words: Box[]): Box[] {
  const lines: Box[] = [];
  for (const { left, top, right, bottom } of words) {
    const line = lines.at(-1);
    if (line && left >= line.left && top < line.bottom && bottom > line.top) {
      line.right = right;
      line.top = Math.min(line.top, top);
      line.bottom = Math.max(line.bottom, bottom);
    } else {
      lines.push({ left, top, right, bottom });
    }
  }
  return lines;
}

export function wordAt({ words }: PageView, x: number, y: number): Word | null {
  return (
    words.find(
      ({ left, right, top, bottom }) => x >= left && x <= right && y >= top && y <= bottom,
    ) ?? null
  );
}

/** Removes the punctuation around a word, so that "(Okonkwo," counts as "Okonkwo". */
export function bareWord(text: string): string {
  return text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function plain(text: string): string {
  return bareWord(text).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Shortens runs of pages: "2-4, 7". */
export function pageList(pages: number[]): string {
  const runs: [first: number, last: number][] = [];
  for (const page of pages) {
    const run = runs.at(-1);
    if (run && run[1] === page - 1) run[1] = page;
    else runs.push([page, page]);
  }
  return runs.map(([first, last]) => (first === last ? `${first}` : `${first}-${last}`)).join(", ");
}
