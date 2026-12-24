import type { NextRequest } from "next/server";

import { readReplacement } from "@/lib/http/form";
import { respond, respondWithProgress } from "@/lib/http/respond";
import { getRuntime } from "@/lib/http/runtime";
import { readAccessKey } from "@/lib/http/session";
import type { DraftProgress } from "@/lib/types";

/** POST /api/submission/files/:id: replace one uploaded file of the draft. Streams progress. */
export function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return respond(async () => {
    const { id } = await params;
    const { pdf, hash } = await readReplacement(await request.formData());
    const accessKey = readAccessKey(request) ?? "";
    return respondWithProgress<DraftProgress>(async (onProgress, signal) => {
      await getRuntime().service.replaceDocument(accessKey, id, hash, pdf, { onProgress, signal });
      return { done: true };
    });
  });
}
