import { NextResponse, type NextRequest } from "next/server";

import { readEdits } from "@/lib/http/form";
import { respond } from "@/lib/http/respond";
import { getRuntime } from "@/lib/http/runtime";
import { readAccessKey } from "@/lib/http/session";

/** POST /api/documents/:id/edits: black out more of a draft file. Body: `{ hash, areas, terms }`. */
export function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return respond(async () => {
    const { id } = await params;
    const { hash, edits } = readEdits(await request.json().catch(() => null));
    const { service } = getRuntime();
    const accessKey = readAccessKey(request) ?? "";
    return NextResponse.json(await service.editDocument(accessKey, id, hash, edits));
  });
}
