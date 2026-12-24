import type { DocumentCheck } from "../types.ts";
import type { Kind, Reading } from "./document-check.ts";

export type Slot = "report" | "presentation";

export interface Client {
  name: string;
  /** Other spellings and abbreviations teams use, such as "RAKMS". */
  aliases: string[];
}

export interface DocumentFacts {
  /** Text of each page after redaction. */
  pages: string[];
  /** Share of pages that are wider than tall. */
  landscape: number;
}

export type Judgment = Pick<DocumentCheck, "verdict" | "reason">;

/** Below this the model has too little to go on, and an image-only file is not evidence of junk. */
const MIN_WORDS = 60;
/** Share of words such as "the" and "of": enough on its own to call a text readable, but slides use few. */
const MIN_COMMON_WORDS = 0.12;
/** Share of ordinary-looking words. A font without a usable character map gives 0.6 or less. */
const MIN_PLAIN_WORDS = 0.65;
const MAX_AVERAGE_WORD = 10;
/** Share of six-word runs that are distinct. Real documents are above 0.75, padding is below 0.25. */
const MIN_DISTINCT_TEXT = 0.4;
const PHRASE_LENGTH = 6;
const SLIDES_LANDSCAPE = 0.8;
const REPORT_LANDSCAPE = 0.2;
const SLIDE_MAX_CHARACTERS = 700;
const REPORT_MIN_CHARACTERS = 450;
const JUNK_PROBABILITY = 0.9;
const OK_PROBABILITY = 0.9;
/** Real tool output and code can look like a manual, so the inside alone may cast doubt but never block. */
const BODY_DOUBT = 0.02;

const KIND_NAMES: Record<Kind, string> = {
  pentest_report: "a penetration test report",
  pentest_slides: "slides about a penetration test",
  research_paper: "a research paper",
  resume: "a resume",
  homework: "homework or a lab exercise",
  manual: "a manual, guide or form",
  other_slides: "slides that are not about a client's penetration test",
  filler: "placeholder text",
  other: "a different kind of document",
};

/** Turns measurements into a verdict. Every doubt ends in "unsure", because nobody can overrule "wrong". */
export function judge(
  facts: DocumentFacts,
  slot: Slot,
  client: Client | null,
  reading: Reading,
): Judgment {
  const text = facts.pages.join("\n");
  const { probabilities } = reading;
  const pentest = probabilities.pentest_report + probabilities.pentest_slides;
  if (1 - pentest >= JUNK_PROBABILITY) {
    const kind = mostLikely(probabilities);
    return {
      verdict: "wrong",
      reason: `This looks like ${KIND_NAMES[kind]}, not ${expected(slot)}.`,
    };
  }

  const shape = shapeOf(facts, text);
  if (shape && shape !== slot) {
    // Some reports are laid out in landscape and some slides are exported as handouts.
    const agreed = probabilities[slot === "report" ? "pentest_slides" : "pentest_report"];
    return {
      verdict: agreed >= JUNK_PROBABILITY ? "wrong" : "unsure",
      reason:
        slot === "report"
          ? "This looks like presentation slides. The written report belongs here."
          : "This looks like a written report. The presentation slides belong here.",
    };
  }

  // A name proves little either way: it is easily replaced in junk, and may be abbreviated in a real report.
  if (client && ![client.name, ...client.aliases].some((name) => mentions(text, name) > 0)) {
    return { verdict: "unsure", reason: `We could not find the name ${client.name} in this file.` };
  }
  const body = reading.bodyProbabilities;
  const insideDiffers = body !== null && body.pentest_report + body.pentest_slides < BODY_DOUBT;
  if (pentest < OK_PROBABILITY || insideDiffers || isPadding(text)) {
    return { verdict: "unsure", reason: `We could not tell whether this is ${expected(slot)}.` };
  }
  return {
    verdict: "ok",
    reason: `This looks like ${expected(slot)}${client ? ` for ${client.name}` : ""}.`,
  };
}

function expected(slot: Slot): string {
  return slot === "report" ? "a penetration test report" : "a penetration test presentation";
}

const COMMON_WORDS =
  /^(?:the|of|and|to|a|in|is|for|on|with|that|are|as|by|be|this|or|an|from|at|was|we|not|it|can)$/i;

/** Explains why a text is not worth judging, or returns null. */
export function readingProblem(text: string): string | null {
  const words = text.match(/\p{L}+/gu) ?? [];
  if (words.length < MIN_WORDS) {
    return "This file has little or no readable text. Image-only PDFs are accepted, but check that this is the right file.";
  }
  const common = words.filter((word) => COMMON_WORDS.test(word)).length / words.length;
  return common >= MIN_COMMON_WORDS || looksLikeWords(words)
    ? null
    : "The text in this file could not be read properly, so we could not check it.";
}

function isPadding(text: string): boolean {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const phrases = new Set<string>();
  const count = words.length - PHRASE_LENGTH + 1;
  for (let index = 0; index < count; index++) {
    phrases.add(words.slice(index, index + PHRASE_LENGTH).join(" "));
  }
  return count > 0 && phrases.size / count < MIN_DISTINCT_TEXT;
}

function looksLikeWords(words: string[]): boolean {
  const average = words.reduce((sum, word) => sum + word.length, 0) / words.length;
  const plain = words.filter(
    (word) => /^[a-z]{2,14}$/i.test(word) && /[aeiouy]/i.test(word),
  ).length;
  return average <= MAX_AVERAGE_WORD && plain / words.length >= MIN_PLAIN_WORDS;
}

function shapeOf({ pages, landscape }: DocumentFacts, text: string): Slot | null {
  const perPage = text.length / pages.length;
  if (landscape >= SLIDES_LANDSCAPE && perPage <= SLIDE_MAX_CHARACTERS) return "presentation";
  if (landscape <= REPORT_LANDSCAPE && perPage >= REPORT_MIN_CHARACTERS) return "report";
  return null;
}

function mostLikely(probabilities: Record<Kind, number>): Kind {
  return (Object.keys(probabilities) as Kind[]).reduce((best, kind) =>
    probabilities[kind] > probabilities[best] ? kind : best,
  );
}

/** Counts a name while ignoring case, spacing, hyphens and punctuation. */
export function mentions(text: string, name: string): number {
  const letters = [...name.normalize("NFKD").toLowerCase()].filter((c) => /[\p{L}\p{N}]/u.test(c));
  if (letters.length < 3) return 0;
  const body = letters
    .map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^\\p{L}\\p{N}]{0,3}");
  return text.normalize("NFKD").match(new RegExp(`(?<![\\p{L}\\p{N}])${body}`, "giu"))?.length ?? 0;
}
