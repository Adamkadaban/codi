import type { Line } from "./image.ts";

/** Settings the detection model was published with. */
const TEXT_PIXEL = 0.2;
const TEXT_LINE = 0.45;
const GROWTH = 1.4;
const MIN_PIXELS = 12;
const MIN_THICKNESS = 3;
/** Beyond this the shape is a block or a stain, whose tilt means nothing. */
const MIN_ELONGATION = 3;

/**
 * Turns the detector's map of text probabilities into lines. The model marks only the core of each line, so
 * every shape is grown again by an amount that depends on its size.
 */
export function findLines(map: Float32Array, width: number, height: number): Line[] {
  const visited = new Uint8Array(map.length);
  const lines: Line[] = [];
  const pixels: number[] = [];
  for (let start = 0; start < map.length; start++) {
    if (visited[start] || map[start] <= TEXT_PIXEL) continue;
    pixels.length = 0;
    pixels.push(start);
    visited[start] = 1;
    let sum = 0;
    for (let index = 0; index < pixels.length; index++) {
      const pixel = pixels[index];
      sum += map[pixel];
      const column = pixel % width;
      const row = (pixel - column) / width;
      for (let y = Math.max(0, row - 1); y <= Math.min(height - 1, row + 1); y++) {
        for (let x = Math.max(0, column - 1); x <= Math.min(width - 1, column + 1); x++) {
          const next = y * width + x;
          if (visited[next] || map[next] <= TEXT_PIXEL) continue;
          visited[next] = 1;
          pixels.push(next);
        }
      }
    }
    if (pixels.length < MIN_PIXELS || sum / pixels.length < TEXT_LINE) continue;
    const line = enclose(pixels, width);
    if (line.thickness >= MIN_THICKNESS) lines.push(grow(line));
  }
  return lines;
}

function enclose(pixels: number[], width: number): Line {
  const xs = pixels.map((pixel) => (pixel % width) + 0.5);
  const ys = pixels.map((pixel) => Math.floor(pixel / width) + 0.5);
  const center = { x: mean(xs), y: mean(ys) };
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let index = 0; index < xs.length; index++) {
    const dx = xs[index] - center.x;
    const dy = ys[index] - center.y;
    xx += dx * dx;
    yy += dy * dy;
    xy += dx * dy;
  }
  const spread = Math.sqrt((xx - yy) ** 2 + 4 * xy ** 2);
  const elongation = Math.sqrt((xx + yy + spread) / Math.max(1e-6, xx + yy - spread));
  const angle = elongation >= MIN_ELONGATION ? Math.atan2(2 * xy, xx - yy) / 2 : 0;
  const along = { x: Math.cos(angle), y: Math.sin(angle) };

  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let index = 0; index < xs.length; index++) {
    const forward = (xs[index] - center.x) * along.x + (ys[index] - center.y) * along.y;
    const down = (ys[index] - center.y) * along.x - (xs[index] - center.x) * along.y;
    left = Math.min(left, forward - 0.5);
    right = Math.max(right, forward + 0.5);
    top = Math.min(top, down - 0.5);
    bottom = Math.max(bottom, down + 0.5);
  }
  const forward = (left + right) / 2;
  const down = (top + bottom) / 2;
  return {
    center: {
      x: center.x + along.x * forward - along.y * down,
      y: center.y + along.y * forward + along.x * down,
    },
    along,
    length: right - left,
    thickness: bottom - top,
  };
}

function grow(line: Line): Line {
  const { length, thickness } = line;
  const distance = (length * thickness * GROWTH) / (2 * (length + thickness));
  return { ...line, length: length + 2 * distance, thickness: thickness + 2 * distance };
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
