import { PDFiumLibrary, type PDFiumDocument, type PDFiumPage } from "@hyzyla/pdfium";

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PageText {
  text: string;
  /** One entry per UTF-16 unit of `text`, in page points with a top-left origin; null for generated characters. */
  boxes: (Box | null)[];
}

/** The raw PDFium exports used here; the wrapper library does not surface character geometry. */
interface PdfiumModule {
  HEAPF64: Float64Array;
  HEAP32: Int32Array;
  _FPDFPage_Flatten(page: number, usage: number): number;
  _FPDFPage_CountObjects(page: number): number;
  _FPDFPage_GetObject(page: number, index: number): number;
  _FPDFPageObj_GetType(object: number): number;
  _FPDFTextObj_SetTextRenderMode(object: number, mode: number): number;
  _FPDFFormObj_CountObjects(form: number): number;
  _FPDFFormObj_GetObject(form: number, index: number): number;
  _malloc(size: number): number;
  _free(pointer: number): void;
  _FPDFText_LoadPage(page: number): number;
  _FPDFText_ClosePage(textPage: number): void;
  _FPDFText_CountChars(textPage: number): number;
  _FPDFText_GetUnicode(textPage: number, index: number): number;
  _FPDFText_GetCharBox(
    textPage: number,
    index: number,
    left: number,
    right: number,
    bottom: number,
    top: number,
  ): number;
  _FPDF_PageToDevice(
    page: number,
    startX: number,
    startY: number,
    sizeX: number,
    sizeY: number,
    rotate: number,
    pageX: number,
    pageY: number,
    deviceX: number,
    deviceY: number,
  ): number;
}

/** PageToDevice returns integers, so map into a grid finer than a point and divide back. */
const SUBPOINT = 16;
const DOUBLE = 8;

let library: Promise<PDFiumLibrary> | null = null;

export async function openPdf(data: Uint8Array): Promise<PDFiumDocument> {
  library ??= PDFiumLibrary.init();
  return (await library).loadDocument(data);
}

const FLATTEN_FOR_DISPLAY = 0;
const FLATTEN_FAILED = 0;

/**
 * Merges form fields and annotations into the page, so their text is searched like any other. The page must
 * be closed and opened again to see the result.
 */
export function flattenPages(document: PDFiumDocument): boolean {
  let succeeded = true;
  for (const page of document.pages()) {
    const { module: pdfium, pageIdx } = page as unknown as {
      module: PdfiumModule;
      pageIdx: number;
    };
    if (pdfium._FPDFPage_Flatten(pageIdx, FLATTEN_FOR_DISPLAY) === FLATTEN_FAILED)
      succeeded = false;
    page.close();
  }
  return succeeded;
}

const TEXT_OBJECT = 1;
const INVISIBLE = 3;
const IMAGE_OBJECT = 3;
const FORM_OBJECT = 5;
const MAX_FORM_DEPTH = 8;

/** Reports whether a page shows any picture, including ones nested in reusable form objects. */
export function hasImages(page: PDFiumPage): boolean {
  const { module: pdfium, pageIdx } = page as unknown as { module: PdfiumModule; pageIdx: number };

  const containsImage = (object: number, depth: number): boolean => {
    const type = pdfium._FPDFPageObj_GetType(object);
    if (type === IMAGE_OBJECT) return true;
    if (type !== FORM_OBJECT) return false;
    if (depth === MAX_FORM_DEPTH) return true;
    return indices(pdfium._FPDFFormObj_CountObjects(object)).some((index) =>
      containsImage(pdfium._FPDFFormObj_GetObject(object, index), depth + 1),
    );
  };
  return indices(pdfium._FPDFPage_CountObjects(pageIdx)).some((index) =>
    containsImage(pdfium._FPDFPage_GetObject(pageIdx, index), 0),
  );
}

/** Stops a page from drawing its text, until it is closed. Shows what the text adds to the picture. */
export function hideText(page: PDFiumPage): void {
  const { module: pdfium, pageIdx } = page as unknown as { module: PdfiumModule; pageIdx: number };

  const hide = (object: number, depth: number): void => {
    const type = pdfium._FPDFPageObj_GetType(object);
    if (type === TEXT_OBJECT) pdfium._FPDFTextObj_SetTextRenderMode(object, INVISIBLE);
    if (type !== FORM_OBJECT || depth === MAX_FORM_DEPTH) return;
    for (const index of indices(pdfium._FPDFFormObj_CountObjects(object))) {
      hide(pdfium._FPDFFormObj_GetObject(object, index), depth + 1);
    }
  };
  for (const index of indices(pdfium._FPDFPage_CountObjects(pageIdx))) {
    hide(pdfium._FPDFPage_GetObject(pageIdx, index), 0);
  }
}

function indices(count: number): number[] {
  return Array.from({ length: Math.max(0, count) }, (_, index) => index);
}

export function countCharacters(page: PDFiumPage): number {
  const { module: pdfium, pageIdx } = page as unknown as { module: PdfiumModule; pageIdx: number };
  const textPage = pdfium._FPDFText_LoadPage(pageIdx);
  const count = pdfium._FPDFText_CountChars(textPage);
  pdfium._FPDFText_ClosePage(textPage);
  return count;
}

export function readPageText(page: PDFiumPage): PageText {
  const { module: pdfium, pageIdx } = page as unknown as { module: PdfiumModule; pageIdx: number };
  const { originalWidth, originalHeight } = page.getOriginalSize();
  const textPage = pdfium._FPDFText_LoadPage(pageIdx);
  const scratch = pdfium._malloc(DOUBLE * 5);
  try {
    let text = "";
    const boxes: (Box | null)[] = [];
    const count = pdfium._FPDFText_CountChars(textPage);
    for (let index = 0; index < count; index++) {
      const character = toCharacter(pdfium._FPDFText_GetUnicode(textPage, index));
      const box = readBox(index, character.trim() === "");
      text += character;
      for (let unit = 0; unit < character.length; unit++) boxes.push(box);
    }
    return { text, boxes };
  } finally {
    pdfium._free(scratch);
    pdfium._FPDFText_ClosePage(textPage);
  }

  function readBox(index: number, isBlank: boolean): Box | null {
    const [left, right, bottom, top] = [0, 1, 2, 3].map((slot) => scratch + slot * DOUBLE);
    if (!pdfium._FPDFText_GetCharBox(textPage, index, left, right, bottom, top)) return null;
    const value = (pointer: number) => pdfium.HEAPF64[pointer / DOUBLE];
    const a = toTopLeft(value(left), value(top));
    const b = toTopLeft(value(right), value(bottom));
    const box = {
      left: Math.min(a.x, b.x),
      top: Math.min(a.y, b.y),
      right: Math.max(a.x, b.x),
      bottom: Math.max(a.y, b.y),
    };
    const isEmpty = box.right <= box.left && box.bottom <= box.top;
    return isEmpty && isBlank ? null : box;
  }

  function toTopLeft(pageX: number, pageY: number): { x: number; y: number } {
    const outX = scratch + 4 * DOUBLE;
    const outY = outX + 4;
    pdfium._FPDF_PageToDevice(
      pageIdx,
      0,
      0,
      Math.round(originalWidth * SUBPOINT),
      Math.round(originalHeight * SUBPOINT),
      0,
      pageX,
      pageY,
      outX,
      outY,
    );
    return { x: pdfium.HEAP32[outX / 4] / SUBPOINT, y: pdfium.HEAP32[outY / 4] / SUBPOINT };
  }
}

function toCharacter(codePoint: number): string {
  if (codePoint === 0 || codePoint > 0x10ffff) return "\ufffd";
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return "\ufffd";
  return String.fromCodePoint(codePoint);
}
