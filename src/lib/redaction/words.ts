import { REPLACEMENT } from "./areas.ts";
import { unpack, type PageLayout } from "./page-file.ts";
import type { Box } from "./pdf-engine.ts";

export interface Word extends Box {
  text: string;
}

/** Lists the words that can still be read on a page, in points and rounded to keep the answer small. */
export function wordsOf({ texts }: PageLayout): Word[] {
  const readable = texts.filter(({ kind }) => kind !== "reread").map(unpack);
  return readable.flatMap(({ text, boxes }) =>
    [...text.matchAll(/\S+/g)].flatMap(({ index, 0: word }) => {
      const letters = boxes.slice(index, index + word.length).filter((box) => box !== null);
      if (letters.length === 0 || word.includes(REPLACEMENT)) return [];
      return {
        text: word,
        left: round(Math.min(...letters.map(({ left }) => left))),
        top: round(Math.min(...letters.map(({ top }) => top))),
        right: round(Math.max(...letters.map(({ right }) => right))),
        bottom: round(Math.max(...letters.map(({ bottom }) => bottom))),
      };
    }),
  );
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
