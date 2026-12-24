import { NextResponse, type NextRequest } from "next/server";

import { readSubmissionForm } from "@/lib/http/form";
import { respond, respondWithProgress } from "@/lib/http/respond";
import { getRuntime } from "@/lib/http/runtime";
import { clearAccessKey, readAccessKey } from "@/lib/http/session";
import type { DraftProgress } from "@/lib/types";

/** GET /api/submission: the signed-in team's draft or submission. */
export function GET(request: NextRequest): Promise<Response> {
  return respond(async () =>
    NextResponse.json(await getRuntime().service.viewTeam(readAccessKey(request) ?? "")),
  );
}

/**
 * POST /api/submission: verify the team, redact its documents, and store them as a private draft. Streams
 * progress, then the access key to sign in with.
 */
export function POST(request: NextRequest): Promise<Response> {
  return respond(async () => {
    const { competition, service } = getRuntime();
    const input = await readSubmissionForm(await request.formData(), competition);
    return respondWithProgress<DraftProgress>((onProgress, signal) =>
      service.createDraft(input, { onProgress, signal }),
    );
  });
}

/** DELETE /api/submission: throw the draft away. */
export function DELETE(request: NextRequest): Promise<Response> {
  return respond(async () => {
    await getRuntime().service.discardDraft(readAccessKey(request) ?? "");
    return clearAccessKey(NextResponse.json({}));
  });
}
