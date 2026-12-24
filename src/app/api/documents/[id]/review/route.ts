import { NextResponse, type NextRequest } from "next/server";

import { respond } from "@/lib/http/respond";
import { getRuntime } from "@/lib/http/runtime";
import { readAccessKey } from "@/lib/http/session";

/** POST /api/documents/:id/review: remember that the team looked through a file. Body: `{ hash, isReviewed }`. */
export function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return respond(async () => {
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const accessKey = readAccessKey(request) ?? "";
    const isReviewed = body?.isReviewed === true;
    await getRuntime().service.markReviewed(accessKey, id, String(body?.hash), isReviewed);
    return NextResponse.json({});
  });
}
