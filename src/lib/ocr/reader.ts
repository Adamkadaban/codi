import { readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import path from "node:path";

import { InferenceSession, Tensor } from "onnxruntime-node";
import sharp from "sharp";

import { findLines } from "./find-lines.ts";
import { straighten, type Image, type Line } from "./image.ts";

/** One recognized line. `positions` holds where each UTF-16 unit of `text` starts and ends, from 0 to 1. */
export interface TextLine {
  line: Line;
  text: string;
  positions: { start: number; end: number }[];
  confidence: number;
}

const DETECTOR_STEP = 32;
/** Finding lines takes time in proportion to pixels and needs fewer of them than reading does. */
const MAX_DETECTOR_PIXELS = 2_100_000;
/** The averages and deviations of the photos the detector was trained on, for blue, green and red. */
const MEAN = [0.485, 0.456, 0.406];
const DEVIATION = [0.229, 0.224, 0.225];

const MAX_THREADS = 4;

const LINE_HEIGHT = 48;
const WIDTH_STEP = 16;
const MIN_WIDTH = 48;
const MAX_WIDTH = 3200;
/** A line this much taller than wide is read from top to bottom or bottom to top. */
const VERTICAL = 1.5;
/** Below this the text may be upside down. */
const DOUBTFUL = 0.9;

export class TextReader {
  private readonly detector: InferenceSession;
  private readonly recognizer: InferenceSession;
  private readonly alphabet: string[];

  private constructor(
    detector: InferenceSession,
    recognizer: InferenceSession,
    alphabet: string[],
  ) {
    this.detector = detector;
    this.recognizer = recognizer;
    this.alphabet = alphabet;
  }

  /** Loads the models from a folder prepared by `fetchModels`. */
  static async open(directory: string): Promise<TextReader> {
    const options = {
      intraOpNumThreads: Math.min(MAX_THREADS, availableParallelism()),
      enableCpuMemArena: false,
      extra: { session: { intra_op: { allow_spinning: "0" } } }, // busy-waiting starves everything else
    };
    const file = (name: string) => path.join(directory, name);
    return new TextReader(
      await InferenceSession.create(file("detector.onnx"), options),
      await InferenceSession.create(file("recognizer.onnx"), options),
      parseAlphabet(await readFile(file("recognizer.yml"), "utf8")),
    );
  }

  /** Reads the text in a picture from top to bottom, except on lines that `isKnown` accepts. */
  async read(image: Image, isKnown: (line: Line) => boolean = () => false): Promise<TextLine[]> {
    const lines: TextLine[] = [];
    for (const line of inReadingOrder(await this.detect(image))) {
      if (isKnown(line)) continue;
      lines.push(await this.recognize(image, line));
    }
    return lines;
  }

  private async detect(image: Image): Promise<Line[]> {
    const shrink = Math.min(1, Math.sqrt(MAX_DETECTOR_PIXELS / (image.width * image.height)));
    const { data, width, height } = await resize(image, shrink);
    const paddedWidth = Math.ceil(width / DETECTOR_STEP) * DETECTOR_STEP;
    const paddedHeight = Math.ceil(height / DETECTOR_STEP) * DETECTOR_STEP;
    const plane = paddedWidth * paddedHeight;
    const input = new Float32Array(plane * 3);
    for (let channel = 0; channel < 3; channel++) {
      const scale = 1 / (255 * DEVIATION[channel]);
      const offset = MEAN[channel] / DEVIATION[channel];
      for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
          input[channel * plane + row * paddedWidth + column] =
            data[(row * width + column) * 4 + channel] * scale - offset;
        }
      }
    }
    const tensor = new Tensor("float32", input, [1, 3, paddedHeight, paddedWidth]);
    const output = await this.detector.run({ [this.detector.inputNames[0]]: tensor });
    const map = output[this.detector.outputNames[0]].data as Float32Array;
    return findLines(map, paddedWidth, paddedHeight).map((line) => ({
      ...line,
      center: { x: line.center.x / shrink, y: line.center.y / shrink },
      length: line.length / shrink,
      thickness: line.thickness / shrink,
    }));
  }

  private async recognize(image: Image, line: Line): Promise<TextLine> {
    const isVertical = line.thickness > line.length * VERTICAL;
    const upright = isVertical ? turn(line, 1) : line;
    const first = await this.recognizeUpright(image, upright);
    if (first.confidence >= DOUBTFUL && !isVertical) return first;
    const second = await this.recognizeUpright(image, turn(upright, 2));
    return second.confidence > first.confidence ? second : first;
  }

  private async recognizeUpright(image: Image, line: Line): Promise<TextLine> {
    const natural = (line.length / line.thickness) * LINE_HEIGHT;
    const width = Math.min(
      MAX_WIDTH,
      Math.max(MIN_WIDTH, Math.ceil(natural / WIDTH_STEP) * WIDTH_STEP),
    );
    const input = new Tensor("float32", straighten(image, line, width, LINE_HEIGHT), [
      1,
      3,
      LINE_HEIGHT,
      width,
    ]);
    const output = await this.recognizer.run({ [this.recognizer.inputNames[0]]: input });
    const { data, dims } = output[this.recognizer.outputNames[0]];
    return { line, ...decode(data as Float32Array, dims[1], dims[2], this.alphabet) };
  }
}

/** Orders lines by row, then from left to right, so that text broken across lines stays together. */
function inReadingOrder(lines: Line[]): Line[] {
  const rows: Line[][] = [];
  for (const line of [...lines].sort((a, b) => a.center.y - b.center.y)) {
    const row = rows.at(-1);
    const isSameRow =
      row && line.center.y - row[0].center.y < Math.min(row[0].thickness, line.thickness) / 2;
    if (isSameRow) row.push(line);
    else rows.push([line]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.center.x - b.center.x));
}

async function resize(image: Image, factor: number): Promise<Image> {
  if (factor === 1) return image;
  const { width, height } = image;
  const { data, info } = await sharp(image.data, { raw: { width, height, channels: 4 } })
    .resize({ width: Math.round(width * factor), height: Math.round(height * factor), fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Turns a line by quarter turns, keeping the area it covers. */
function turn(line: Line, quarters: 1 | 2): Line {
  const { along, length, thickness } = line;
  if (quarters === 2) return { ...line, along: { x: -along.x, y: -along.y } };
  return { ...line, along: { x: -along.y, y: along.x }, length: thickness, thickness: length };
}

/** The model names a character, or none, for each step from left to right. Repeats belong to one character. */
function decode(scores: Float32Array, steps: number, classes: number, alphabet: string[]) {
  const characters: { text: string; step: number }[] = [];
  let previous = 0;
  let total = 0;
  for (let step = 0; step < steps; step++) {
    let best = 0;
    for (let index = 1; index < classes; index++) {
      if (scores[step * classes + index] > scores[step * classes + best]) best = index;
    }
    if (best !== 0 && best !== previous) {
      characters.push({ text: alphabet[best - 1] ?? "", step });
      total += scores[step * classes + best];
    }
    previous = best;
  }

  let text = "";
  const positions: TextLine["positions"] = [];
  characters.forEach(({ text: character, step }, index) => {
    const before = characters[index - 1]?.step ?? -1;
    const after = characters[index + 1]?.step ?? steps;
    const start = index === 0 ? 0 : (before + step + 1) / 2 / steps;
    const end = index === characters.length - 1 ? 1 : (step + after + 1) / 2 / steps;
    text += character;
    for (let unit = 0; unit < character.length; unit++) positions.push({ start, end });
  });
  return { text, positions, confidence: characters.length ? total / characters.length : 0 };
}

/** Reads the character list from the model's settings, which is the only part of that YAML we need. */
function parseAlphabet(settings: string): string[] {
  const list = settings.slice(settings.indexOf("character_dict:")).split("\n").slice(1);
  const characters = list
    .filter((line) => line.startsWith("  - "))
    .map((line) => line.slice(4))
    .map((item) => {
      if (item.startsWith("'")) return item.slice(1, -1).replaceAll("''", "'");
      return item.startsWith('"') ? (JSON.parse(item) as string) : item;
    });
  return [...characters, " "];
}
