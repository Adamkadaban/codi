import { openPdf, readPageText } from "../redaction/pdf-engine.ts";
import type { DocumentFacts } from "./verdict.ts";

export async function readPdf(data: Uint8Array): Promise<DocumentFacts> {
  const document = await openPdf(data);
  try {
    const pages: string[] = [];
    let landscapePages = 0;
    for (const page of document.pages()) {
      const { originalWidth, originalHeight } = page.getOriginalSize();
      if (originalWidth > originalHeight) landscapePages += 1;
      pages.push(readPageText(page).text);
      page.close();
    }
    return { pages, landscape: landscapePages / pages.length };
  } finally {
    document.destroy();
  }
}
