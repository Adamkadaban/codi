import { randomBytes } from "node:crypto";

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import sharp from "sharp";

/**
 * Builds a PDF that is only a picture of text, like a scan or a screenshot. `angle` is in degrees. `layer` is
 * selectable text behind the picture, as scanners add it.
 */
export async function makeScan(
  lines: string[],
  { size = 24, angle = 0, layer = [] as string[] } = {},
): Promise<Buffer> {
  const rows = lines.map(
    (line, row) =>
      `<text x="60" y="${400 + row * size * 2}">${line.replaceAll("&", "&amp;")}</text>`,
  );
  const picture = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="1275" height="1650"><rect width="100%" height="100%" fill="#1e1e2e"/><g font-family="DejaVu Sans, Liberation Sans, sans-serif" font-size="${size}" fill="#cdd6f4" transform="rotate(${angle} 640 825)">${rows.join("")}</g></svg>`,
    ),
  )
    .png()
    .toBuffer();
  const document = await PDFDocument.create();
  const image = await document.embedPng(picture);
  const page = document.addPage([612, 792]);
  const points = 612 / 1275;
  layer.forEach((line, row) =>
    page.drawText(line, {
      x: 60 * points,
      y: 792 - (400 + row * size * 2) * points,
      size: size * points,
    }),
  );
  page.drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
  return Buffer.from(await document.save());
}

/** Builds a PDF with one text line per entry and a solid green figure below the text. */
export async function makePdf(
  title: string,
  lines: string[],
  { pages = 1, attachmentBytes = 0 } = {},
): Promise<Buffer> {
  const document = await PDFDocument.create();
  if (attachmentBytes > 0) await document.attach(randomBytes(attachmentBytes), "padding.bin");
  document.setAuthor("Jordan Rivera");
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < pages; index++) {
    const page = document.addPage([612, 792]);
    page.drawText(title, { x: 50, y: 720, size: 22, font });
    lines.forEach((line, row) => page.drawText(line, { x: 50, y: 680 - row * 20, size: 12, font }));
    page.drawRectangle({ x: 50, y: 100, width: 200, height: 100, color: rgb(0, 0.6, 0.3) });
  }
  return Buffer.from(await document.save());
}
