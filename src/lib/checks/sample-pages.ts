export interface SampleOptions {
  /** Upper bound on the characters shown to the model; about 3.5 characters make one token. */
  maxCharacters: number;
}

export const DEFAULT_SAMPLE: SampleOptions = { maxCharacters: 7000 };

const START_SHARE = 0.5;
const HEADINGS_SHARE = 0.22;
const MIDDLE_SHARE = 0.14;
const MAX_HEADING_LENGTH = 90;
const REPEATED_ON_PAGES = 0.3;
const MIN_PAGES_FOR_REPEATS = 5;
/** Contents pages use runs of dots between title and page number, which cost tokens and say nothing. */
const LEADER = /(?:[.…·_]\s?){4,}/g;

/** Picks the start, middle, end and headings of a document, so the model sees its shape without reading it all. */
export function sampleDocument(pages: string[], options = DEFAULT_SAMPLE): string {
  const lines = dropRepeatedLines(pages.map(toLines));
  const whole = lines.map((page, index) => labelled(index, page.join("\n")));
  const everything = whole.join("\n");
  if (everything.length <= options.maxCharacters) return everything;

  const share = (part: number) => Math.floor(options.maxCharacters * part);
  const start = everything.slice(0, share(START_SHARE));
  const end = everything.slice(-share(1 - START_SHARE - HEADINGS_SHARE - MIDDLE_SHARE));
  const middleFrom = Math.floor(everything.length / 2);
  const middle = everything.slice(middleFrom, middleFrom + share(MIDDLE_SHARE));
  return [
    `== START ==\n${start}`,
    `== HEADINGS FROM ALL PAGES ==\n${headings(lines, share(HEADINGS_SHARE))}`,
    `== MIDDLE ==\n${middle}`,
    `== END ==\n${end}`,
  ].join("\n\n");
}

const MIN_PAGES_FOR_BODY = 6;
const BODY_POSITIONS = [0.3, 0.5, 0.7];
const BODY_EXCERPT_LENGTH = 700;

/**
 * Picks text from inside the document only. A false cover page or instructions to the model are cheap to put
 * at the start or end, so a second opinion that never sees those is harder to fool.
 */
export function sampleBody(pages: string[]): string | null {
  if (pages.length < MIN_PAGES_FOR_BODY) return null;
  const lines = dropRepeatedLines(pages.map(toLines)).map((page) => page.join("\n"));
  const inner = lines.slice(1, -1).join("\n");
  if (inner.length < BODY_EXCERPT_LENGTH) return null;
  return BODY_POSITIONS.map((position) => {
    const from = Math.floor(inner.length * position);
    return `== EXCERPT ==\n${inner.slice(from, from + BODY_EXCERPT_LENGTH)}`;
  }).join("\n\n");
}

function labelled(index: number, text: string): string {
  return `[page ${index + 1}]\n${text}`;
}

function toLines(page: string): string[] {
  return page
    .replace(LEADER, " ")
    .split(/[\r\n]+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** Running headers and footers would otherwise fill the headings list. */
function dropRepeatedLines(pages: string[][]): string[][] {
  if (pages.length < MIN_PAGES_FOR_REPEATS) return pages;
  const key = (line: string) => line.replace(/\d+/g, "#");
  const seenOn = new Map<string, number>();
  for (const page of pages) {
    for (const line of new Set(page.map(key))) seenOn.set(line, (seenOn.get(line) ?? 0) + 1);
  }
  const limit = Math.max(3, pages.length * REPEATED_ON_PAGES);
  const kept = new Set<string>();
  return pages.map((page) =>
    page.filter((line) => {
      if (seenOn.get(key(line))! <= limit) return true;
      if (kept.has(key(line))) return false;
      kept.add(key(line));
      return true;
    }),
  );
}

/** Spreads the choice over the whole document, so a few real pages in front of junk do not hide it. */
function headings(pages: string[][], maxCharacters: number): string {
  const found = [...new Set(pages.flatMap((page) => page.filter(looksLikeHeading).slice(0, 3)))];
  const average = found.reduce((sum, line) => sum + line.length + 1, 0) / Math.max(1, found.length);
  const step = Math.max(1, (found.length * average) / maxCharacters);
  const chosen: string[] = [];
  for (let index = 0; index < found.length; index += step) chosen.push(found[Math.floor(index)]);
  return chosen.join("\n").slice(0, maxCharacters);
}

function looksLikeHeading(line: string): boolean {
  if (line.length < 4 || line.length > MAX_HEADING_LENGTH || /[.,;:]$/.test(line)) return false;
  if (!/\p{L}{3}/u.test(line)) return false;
  if (/^(?:\d+(?:\.\d+)*\.?|[A-Z]\.|Appendix)\s+\p{Lu}/u.test(line)) return true;
  const words = line.split(" ").filter((word) => /^\p{L}/u.test(word));
  const capitalised = words.filter((word) => /^\p{Lu}/u.test(word)).length;
  return words.length > 0 && words.length <= 10 && capitalised / words.length >= 0.6;
}

const MAX_NAME_LINES_LENGTH = 1400;
const NAME_HINT =
  /\b(?:university|college|institute of technology|polytechnic|alumni|professor|prepared by|written by|authored by|presented by|team (?:lead|captain|members?)|captain|mr\.|ms\.|mrs\.|linkedin\.com)\b/i;
const CAPITALISED_PAIR = /(?<![\p{L}\p{N}])(\p{Lu}[\p{Ll}'’-]+) (\p{Lu}[\p{L}'’-]+)/gu;
/** A pair of words this frequent is a product, a heading or the client. */
const MAX_PAIR_COUNT = 4;

/** Lines from anywhere in the document that may hold a name, since names hide outside the sampled pages. */
export function nameLines(pages: string[]): string {
  const lines = pages.flatMap(toLines);
  const isRareName = rareNameFinder(lines);
  const hinted = lines.filter((line) => NAME_HINT.test(line));
  const named = lines.filter((line) => !NAME_HINT.test(line) && isRareName(line));
  const half = MAX_NAME_LINES_LENGTH / 2;
  const first = spread(hinted, Math.max(half, MAX_NAME_LINES_LENGTH - totalLength(named)));
  return [first, spread(named, MAX_NAME_LINES_LENGTH - first.length)].filter(Boolean).join("\n");
}

/** Recognises "Maya Okonkwo" but not "Access Control": the words of a name never appear in lower case. */
function rareNameFinder(lines: string[]): (line: string) => boolean {
  const lowercase = new Set<string>();
  const pairs = new Map<string, number>();
  for (const line of lines) {
    for (const word of line.match(/(?<![\p{L}\p{N}])\p{Ll}[\p{Ll}'’-]+/gu) ?? [])
      lowercase.add(word);
    for (const [pair] of line.matchAll(CAPITALISED_PAIR))
      pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  return (line) =>
    [...line.matchAll(CAPITALISED_PAIR)].some(
      ([pair, first, second]) =>
        pairs.get(pair)! <= MAX_PAIR_COUNT &&
        !lowercase.has(first.toLowerCase()) &&
        !lowercase.has(second.toLowerCase()),
    );
}

function totalLength(lines: string[]): number {
  return lines.reduce((sum, line) => sum + Math.min(line.length, MAX_NAME_LINE) + 1, 0);
}

const MAX_NAME_LINE = 140;

function spread(lines: string[], maxCharacters: number): string {
  const unique = [...new Set(lines.map((line) => line.slice(0, MAX_NAME_LINE)))];
  const step = Math.max(1, totalLength(unique) / maxCharacters);
  const chosen: string[] = [];
  for (let index = 0; index < unique.length; index += step) chosen.push(unique[Math.floor(index)]);
  return chosen.join("\n").slice(0, maxCharacters);
}
