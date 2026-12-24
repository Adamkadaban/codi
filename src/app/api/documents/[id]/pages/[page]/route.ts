import type { NextRequest } from "next/server";

import { NotFoundError } from "@/lib/errors";
import { respond } from "@/lib/http/respond";
import { getRuntime } from "@/lib/http/runtime";
import { readAccessKey } from "@/lib/http/session";

/** GET /api/documents/:id/pages/:page: the picture of one page of a draft file, counted from 1. */
export function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; page: string }> },
): Promise<Response> {
  return respond(async () => {
    const { id, page } = await params;
    const { data, layout } = await getRuntime().service.openPages(readAccessKey(request) ?? "", id);
    const image = layout[Number(page) - 1]?.image;
    if (!image) throw new NotFoundError("That page does not exist.");
    const jpeg = data.subarray(image.start, image.start + image.length);
    return new Response(new Uint8Array(jpeg), { headers: { "Content-Type": "image/jpeg" } });
  });
}
