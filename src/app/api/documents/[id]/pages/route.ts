import { NextResponse, type NextRequest } from "next/server";

import { respond } from "@/lib/http/respond";
import { getRuntime } from "@/lib/http/runtime";
import { readAccessKey } from "@/lib/http/session";
import { wordsOf } from "@/lib/redaction/words";

/** GET /api/documents/:id/pages: size and words of each page of a draft file. */
export function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return respond(async () => {
    const { id } = await params;
    const opened = await getRuntime().service.openPages(readAccessKey(request) ?? "", id);
    const pages = opened.layout.map((page) => ({
      width: page.width,
      height: page.height,
      words: wordsOf(page),
    }));
    return NextResponse.json({ hash: opened.document.sha256, pages });
  });
}
