import {
  endOfCharacter,
  findSensitive,
  fold,
  mergeRanges,
  simplify,
  type TextRange,
} from "./sensitive.ts";

/** What recognition returns instead of the @ in an address. */
const MISREAD_AT =
  /(?<=[\p{L}\p{N}]{2})[\u00a9\u00ae\u00e9\u00ea\u20ac](?=[\w-]{2,63}\.\p{Ll}{2,})/gu;
/** Circled signs, such as the one in Kali's prompt, which would otherwise count as part of a word. */
const SIGNS = /[\u2460-\u24ff\u3251-\u32bf]/g;

/** An address in which dots were lost or became spaces. */
const LOOSE_EMAIL =
  /[\p{L}\p{N}._%+-]{2,64}@ ?[\p{L}\p{N}-]{1,63}(?:[ .,]{1,2}[\p{L}\p{N}-]{1,63}){0,3}?[ .,]{0,2}(?:edu|com|org|net|gov)(?![\p{L}\p{N}])/giu;
/** Something that ends like an address, with the word before it, in case an underscore became a space. */
const ADDRESS =
  /(?:[\p{L}\p{N}.-]{2,40} )?[^\s]{4,100}\.(?:edu|com|org|net|gov)(?![\p{L}\p{N}])/giu;
const MIN_NAME_IN_ADDRESS = 4;

/** Runs on text whose letters that look like digits were replaced. */
const LOOSE_PHONE =
  /(?<![\p{L}\p{N}.-])(?:\+?1[^\p{L}\p{N}\n]{0,2})?\(?\d{3}[^\p{L}\p{N}\n]{0,3}\d{3}[^\p{L}\p{N}\n]{1,3}\d{4}(?![\p{L}\p{N}])/gu;
const DIGITS: Record<string, string> = {
  O: "0",
  o: "0",
  U: "0",
  I: "1",
  l: "1",
  i: "1",
  S: "5",
  B: "8",
};
const MIN_REAL_DIGITS = 7;

const WORD_UNIT = /[\p{L}\p{N}]/u;
const LETTERS_PER_MISTAKE = 5;
const MAX_MISTAKES = 3;
/** Recognition can drop the space or sign after a name, which joins it to the next word. */
const MIN_LENGTH_WITHIN_WORDS = 7;
const LOOKALIKES: Record<string, string> = {
  i: "l",
  "1": "l",
  "|": "l",
  "!": "l",
  "0": "o",
  "5": "s",
};

/**
 * Finds what `findSensitive` finds, in text recognized in a picture, where some characters are mistaken for
 * others. It errs towards blacking out too much.
 */
export function findSensitiveInPicture(text: string, terms: string[]): TextRange[] {
  const corrected = text.replace(MISREAD_AT, "@").replace(SIGNS, " ");
  const { text: folded, origins } = fold(corrected);
  const glyphs = lookalikes(folded);
  const isWord = Array.from({ length: glyphs.length }, (_, index) => WORD_UNIT.test(glyphs[index]));
  const names = terms.map((term) => lookalikes(simplify(term)));
  const matches = [
    ...ranges(folded, LOOSE_EMAIL),
    ...findPhones(folded),
    ...findOwnAddresses(folded, glyphs, names),
    ...names.flatMap((name) => findAlmost(glyphs, isWord, name)),
  ];
  return mergeRanges([
    ...findSensitive(corrected, terms),
    ...matches.map(({ start, end }) => ({
      start: origins[start],
      end: endOfCharacter(text, origins[end - 1]),
    })),
  ]);
}

function ranges(text: string, pattern: RegExp): TextRange[] {
  return [...text.matchAll(pattern)].map(({ index, 0: match }) => ({
    start: index,
    end: index + match.length,
  }));
}

/** Makes characters equal that look alike. Keeps the length. */
function lookalikes(text: string): string {
  return text.toLowerCase().replace(/[i1|!05]/g, (character) => LOOKALIKES[character]);
}

function findPhones(text: string): TextRange[] {
  const digits = text.replace(/[OoUIliSB]/g, (character) => DIGITS[character]);
  return ranges(digits, LOOSE_PHONE).filter(
    ({ start, end }) => (text.slice(start, end).match(/\d/g)?.length ?? 0) >= MIN_REAL_DIGITS,
  );
}

/** Finds addresses that contain one of the team's names, even if the @ was not recognized at all. */
function findOwnAddresses(text: string, glyphs: string, names: string[]): TextRange[] {
  const words = names
    .flatMap((name) => name.split(/\s+/))
    .filter((word) => word.length >= MIN_NAME_IN_ADDRESS);
  return ranges(text, ADDRESS).filter(({ start, end }) => {
    const address = glyphs.slice(start, end);
    return words.some((word) => address.includes(word));
  });
}

/** Finds whole words that differ from `term` by at most one character in five, and long terms anywhere. */
function findAlmost(text: string, isWord: boolean[], term: string): TextRange[] {
  const allowed = Math.min(MAX_MISTAKES, Math.floor(term.length / LETTERS_PER_MISTAKE));
  const found: TextRange[] = [];
  if (term.length >= MIN_LENGTH_WITHIN_WORDS) {
    for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + 1)) {
      found.push({ start: at, end: at + term.length });
    }
  }
  return [...found, ...closestWords(text, isWord, term, allowed)];
}

const UNREACHABLE = 1000;

/**
 * Edit distance from `term` to every stretch of `text` that starts and ends at a word boundary, computed in
 * one pass over the text. Keeps the closest end for each start.
 */
function closestWords(text: string, isWord: boolean[], term: string, allowed: number): TextRange[] {
  let distance = new Uint16Array(text.length + 1).fill(UNREACHABLE);
  let start = Uint32Array.from(distance, (_, index) => index);
  for (let index = 0; index < text.length; index++) {
    if (isWord[index] && !isWord[index - 1]) distance[index] = 0;
  }
  for (let row = 1; row <= term.length; row++) {
    const nextDistance = new Uint16Array(text.length + 1);
    const nextStart = new Uint32Array(text.length + 1);
    nextDistance[0] = distance[0] + 1;
    for (let column = 1; column <= text.length; column++) {
      const same = text[column - 1] === term[row - 1] ? 0 : 1;
      let best = distance[column - 1] + same;
      let from = start[column - 1];
      if (distance[column] + 1 < best) {
        best = distance[column] + 1;
        from = start[column];
      }
      if (nextDistance[column - 1] + 1 < best) {
        best = nextDistance[column - 1] + 1;
        from = nextStart[column - 1];
      }
      nextDistance[column] = best;
      nextStart[column] = from;
    }
    distance = nextDistance;
    start = nextStart;
  }

  const closest = new Map<number, { end: number; mistakes: number }>();
  for (let end = 1; end <= text.length; end++) {
    if (distance[end] > allowed || !isWord[end - 1] || isWord[end]) continue;
    const known = closest.get(start[end]);
    if (known && known.mistakes <= distance[end]) continue;
    closest.set(start[end], { end, mistakes: distance[end] });
  }
  return [...closest].map(([from, { end }]) => ({ start: from, end }));
}
