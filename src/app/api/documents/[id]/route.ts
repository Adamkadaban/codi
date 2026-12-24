import type { NextRequest } from "next/server";

import { respond } from "@/lib/http/respond";
import { getRuntime } from "@/lib/http/runtime";
import { readAccessKey } from "@/lib/http/session";
import { PDF_CONTENT_TYPE } from "@/lib/submissions/service";

/** GET /api/documents/:id: decrypt and return one document. */
export function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return respond(async () => {
    const { id } = await params;
    const { document, data } = await getRuntime().service.openDocument(readAccessKey(request), id);
    return new Response(new Uint8Array(data), {
      headers: {
        "Content-Type": PDF_CONTENT_TYPE,
        "Content-Disposition": `inline; filename="${document.filename}"`,
        "Content-Length": String(data.length),
      },
    });
  });
}
