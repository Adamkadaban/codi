import { InvalidUploadError } from "../errors.ts";

export interface TextRange {
  start: number;
  end: number;
}

/**
 * Every quantifier is bounded, so a hostile document cannot make matching take quadratic time. Narrow columns
 * break addresses anywhere, so one break is allowed after punctuation before the @, one inside the first part
 * of the domain, and one after each dot. What follows must look like a continuation, not a new sentence.
 */
const EMAIL =
  /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}(?:(?<=[._%+-])[\r\n]{1,4}[\p{L}\p{N}._%+-]{1,64})?[\r\n]{0,4}@[\r\n]{0,4}[\p{L}\p{N}-]{1,63}(?:[\r\n]{1,4}[\p{L}\p{N}-]{0,63})?\.(?:[\r\n]{1,4}(?=\p{Ll}|(?:EDU|COM|ORG|NET|GOV)\b))?(?:[\p{L}\p{N}-]{1,63}\.(?:[\r\n]{1,4}(?=\p{Ll}|(?:EDU|COM|ORG|NET|GOV)\b))?){0,7}(?:\p{L}{2,24}|\p{L}[\r\n]{1,4}\p{L}{1,3}(?![\p{L}\p{N}]))/gu;
/**
 * Requires separators or a leading +, so hashes, ports and timestamps are not mistaken for numbers. Three
 * numbers stacked on separate lines are a column, such as a list of ports, and not a phone number.
 */
const PHONE =
  /(?<![\p{L}\p{N}.-])(?:\+\d{1,3}(?:[ .-]?[\r\n]{1,4}|[ .-])?(?:\(?\d{1,4}\)?(?:[ .-]?[\r\n]{1,4}|[ .-])?){2,4}\d{2,4}|(?!\d{3}[\r\n]+\d{3}[\r\n]+\d{4})(?:1[ .-])?(?:\(\d{3}\)[ .-]?[\r\n]{0,4}|\d{3}(?:[ .-]?[\r\n]{1,4}|[ .-]))\d{3}(?:[ .-]?[\r\n]{1,4}|[ .-])\d{4})(?![\p{L}\p{N}])/gu;
const SSN = /(?<![\p{L}\p{N}-])\d{3}[- ][\r\n]{0,4}\d{2}[- ][\r\n]{0,4}\d{4}(?![\p{L}\p{N}-])/gu;

export const MIN_TERM_LENGTH = 2;
export const MAX_TERMS = 200;
export const MAX_TERM_LENGTH = 100;

/** PDFium's marker for a hyphen that splits a word across lines; it reports no line break there. */
const LINE_END_HYPHEN = /[\u0002\ufffe]/g;
const HYPHENS = /[\u00ad\u2010-\u2015]/g;
const APOSTROPHES = /[\u2018\u2019\u02bc\u0060\u00b4]/g;
/** Where a line may end inside a word, with or without a hyphen. */
const WORD_BREAK = "(?:[\\u0002\\ufffe][\\r\\n]{0,4}|-?[\\r\\n]{1,4})?";

/** Splits a free-text list (commas, semicolons or newlines) into terms a team wants removed. */
export function parseTerms(input: string): string[] {
  const terms = input
    .split(/[\n,;]/)
    .map((term) => term.trim())
    .filter((term) => term.length >= MIN_TERM_LENGTH);
  const unique = [...new Set(terms)];
  if (unique.length > MAX_TERMS) {
    throw new InvalidUploadError(`List at most ${MAX_TERMS} names to redact.`);
  }
  const tooLong = unique.find((term) => term.length > MAX_TERM_LENGTH);
  if (tooLong) {
    throw new InvalidUploadError(
      `Put each name to redact on its own line. This one is too long: "${tooLong.slice(0, 40)}..."`,
    );
  }
  return unique;
}

/** Finds contact details and the team's own terms, returning sorted, non-overlapping ranges of `text`. */
export function findSensitive(text: string, terms: string[]): TextRange[] {
  const { text: folded, origins } = fold(text);
  const withHyphens = folded.replace(LINE_END_HYPHEN, "-");
  const matches = [
    ...[EMAIL, PHONE, SSN].flatMap((pattern) => [...withHyphens.matchAll(pattern)]),
    ...terms.flatMap((term) => [...folded.matchAll(termPattern(term))]),
  ];
  return mergeRanges(
    matches.map(({ index, 0: match }) => ({
      start: origins[index],
      end: endOfCharacter(text, origins[index + match.length - 1]),
    })),
  );
}

/** Includes accents stored as separate characters after the one at `position`. */
export function endOfCharacter(text: string, position: number): number {
  let end = position + String.fromCodePoint(text.codePointAt(position)!).length;
  while (end < text.length && /\p{M}/u.test(text[end])) end += 1;
  return end;
}

/** Text prepared for matching, with the position in the original of each of its UTF-16 units. */
interface Reading {
  text: string;
  origins: number[];
}

/** Drops accents and unifies punctuation, so "José O\u2019Brien" and "Jose O'Brien" match each other. */
export function fold(text: string): Reading {
  let folded = "";
  const origins: number[] = [];
  let position = 0;
  for (const character of text) {
    const simple = simplify(character);
    folded += simple;
    for (let unit = 0; unit < simple.length; unit++) origins.push(position);
    position += character.length;
  }
  return { text: folded, origins };
}

export function simplify(text: string): string {
  return text
    .replace(APOSTROPHES, "'") // first, because NFKD splits an acute accent into a space and a mark
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(HYPHENS, "-");
}

/** Matches whole words case-insensitively, wherever layout happens to break them. */
function termPattern(term: string): RegExp {
  const body = simplify(term)
    .split(/\s+/)
    .map((word) => [...word].map(characterPattern).join(""))
    .join("\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "giu");
}

/** A hyphen gets a narrower break of its own; with two ways to match one marker, time would grow exponentially. */
function characterPattern(character: string, index: number, word: string[]): string {
  if (character === "-") return "[\\-\\u0002\\ufffe][\\r\\n]{0,4}";
  const escaped = character.replace(/[.*+?^${}()|[\]\\/]/, "\\$&");
  const next = word[index + 1];
  return next === undefined || next === "-" ? escaped : escaped + WORD_BREAK;
}

export function mergeRanges(ranges: TextRange[]): TextRange[] {
  const merged: TextRange[] = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}
