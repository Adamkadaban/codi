import sharp, { type Channels } from "sharp";

import type { Canvas } from "./areas.ts";

const JPEG_QUALITY = 82;

/** Encodes a page for storage, shrinking it to `maxWidth` pixels if it is wider. */
export function encodePage(canvas: Canvas, maxWidth = canvas.width): Promise<Buffer> {
  const { data, width, height } = canvas;
  return sharp(data, { raw: { width, height, channels: canvas.channels as Channels } })
    .resize({ width: maxWidth, withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: JPEG_QUALITY, chromaSubsampling: "4:4:4" })
    .toBuffer();
}
