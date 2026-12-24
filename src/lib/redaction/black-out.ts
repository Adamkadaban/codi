import { areasOf, isUnder, padded, rangesUnder, withoutRanges } from "./areas.ts";
import type { RecognizedText } from "./page-file.ts";
import type { Box } from "./pdf-engine.ts";
import { findSensitiveInPicture } from "./sensitive-in-picture.ts";
import { findSensitive, mergeRanges, type TextRange } from "./sensitive.ts";

export interface BlackOut {
  /** What to paint over. */
  boxes: Box[];
  /** What can still be read afterwards. */
  texts: RecognizedText[];
  /** How many separate things that removes. */
  count: number;
}

const MOSTLY_HIDDEN = 0.6;

/**
 * Finds sensitive text on one page and removes it, together with whatever is under `areas`. What leaves the text
 * is always painted over completely, so nobody is told that something is gone which they can still make out.
 */
export function blackOut(texts: RecognizedText[], terms: string[], areas: Box[] = []): BlackOut {
  const found = texts.map((content) => findIn(content, terms));
  const matches = texts.map((content, index) => areasOf(content, found[index]));
  const boxes = [...areas, ...matches.flat(2)].map(padded);
  const under = texts.map((content) => rangesUnder(content, boxes));

  const painted = [
    ...boxes,
    ...texts.flatMap((content, index) => areasOf(content, under[index]).flat()),
  ];
  // Boxes of recognized characters overlap, so painting one can hide the next. Painting that one completely,
  // too, could go on along the whole line.
  const mostlyHidden = texts.map((content) => rangesUnder(content, painted, MOSTLY_HIDDEN));

  const inLayer = matches.filter((_, index) => texts[index].kind === "layer").flat();
  const onlyInPicture = matches
    .filter((_, index) => texts[index].kind !== "layer")
    .flat()
    .filter((match) => !match.every((box) => isUnder(box, inLayer.flat().map(padded))));
  return {
    boxes: painted,
    texts: texts.map((content, index) => ({
      ...withoutRanges(
        content,
        mergeRanges([...found[index], ...under[index], ...mostlyHidden[index]]),
      ),
      kind: content.kind,
    })),
    count: areas.length + inLayer.length + onlyInPicture.length,
  };
}

export function findIn({ text, kind }: RecognizedText, terms: string[]): TextRange[] {
  return kind === "layer" ? findSensitive(text, terms) : findSensitiveInPicture(text, terms);
}
