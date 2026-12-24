import { NextResponse, type NextRequest } from "next/server";

import { respond } from "@/lib/http/respond";
import { getRuntime } from "@/lib/http/runtime";
import { readAccessKey } from "@/lib/http/session";
import type { ReviewedDraft } from "@/lib/submissions/service";

/** POST /api/submission/confirm: make the reviewed draft final. Body: `{ hashes, expectsRelease }`. */
export function POST(request: NextRequest): Promise<Response> {
  return respond(async () => {
    const body = (await request.json().catch(() => null)) as Partial<ReviewedDraft> | null;
    const hashes = Array.isArray(body?.hashes) ? body.hashes.map(String) : [];
    const reviewed = { hashes, expectsRelease: body?.expectsRelease === true };
    await getRuntime().service.confirmDraft(readAccessKey(request) ?? "", reviewed);
    return NextResponse.json({});
  });
}
