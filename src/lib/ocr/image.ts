/** Pixels as PDFium renders them: four bytes each, blue first. */
export interface Image {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** A tilted rectangle around one line of text. `along` is the unit vector in reading direction. */
export interface Line {
  center: Point;
  along: Point;
  length: number;
  thickness: number;
}

/** Turns distances along and across a line, from its center, into a position on the page. */
export function pointOn({ center, along }: Line, forward: number, down: number): Point {
  return {
    x: center.x + along.x * forward - along.y * down,
    y: center.y + along.y * forward + along.x * down,
  };
}

const CHANNELS = 3;

/** Cuts a line out of the image, straightened, as the recognizer's input tensor. */
export function straighten(image: Image, line: Line, width: number, height: number): Float32Array {
  const plane = width * height;
  const output = new Float32Array(plane * CHANNELS);
  const stepX = line.length / width;
  const stepY = line.thickness / height;
  const { data, width: imageWidth, height: imageHeight } = image;
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const { x, y } = pointOn(
        line,
        (column + 0.5) * stepX - line.length / 2,
        (row + 0.5) * stepY - line.thickness / 2,
      );
      const left = clamp(x - 0.5, imageWidth - 1);
      const top = clamp(y - 0.5, imageHeight - 1);
      const x0 = Math.floor(left);
      const y0 = Math.floor(top);
      const x1 = Math.min(x0 + 1, imageWidth - 1);
      const y1 = Math.min(y0 + 1, imageHeight - 1);
      const right = left - x0;
      const bottom = top - y0;
      for (let channel = 0; channel < CHANNELS; channel++) {
        const at = (px: number, py: number) => data[(py * imageWidth + px) * 4 + channel];
        const upper = at(x0, y0) * (1 - right) + at(x1, y0) * right;
        const lower = at(x0, y1) * (1 - right) + at(x1, y1) * right;
        const value = upper * (1 - bottom) + lower * bottom;
        output[channel * plane + row * width + column] = value / 127.5 - 1;
      }
    }
  }
  return output;
}

function clamp(value: number, max: number): number {
  return Math.min(Math.max(value, 0), max);
}
