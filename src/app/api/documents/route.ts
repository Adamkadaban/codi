import { NextResponse, type NextRequest } from "next/server";

import { respond } from "@/lib/http/respond";
import { getRuntime } from "@/lib/http/runtime";
import { readAccessKey } from "@/lib/http/session";

/** GET /api/documents: every shared document, grouped by team. */
export function GET(request: NextRequest): Promise<Response> {
  return respond(async () => {
    const teams = await getRuntime().service.listDocuments(readAccessKey(request));
    return NextResponse.json({ teams });
  });
}
