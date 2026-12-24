import { NextResponse, type NextRequest } from "next/server";

import { InvalidUploadError } from "@/lib/errors";
import { readCredentials } from "@/lib/http/form";
import { respond } from "@/lib/http/respond";
import { getRuntime } from "@/lib/http/runtime";
import { clearAccessKey, setAccessKey } from "@/lib/http/session";

/** POST /api/session: sign in with an access key, or with portal credentials to replace a lost key. */
export function POST(request: NextRequest): Promise<Response> {
  return respond(async () => {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) throw new InvalidUploadError("Expected a JSON body.");

    const { service } = getRuntime();
    if (typeof body.accessKey === "string") {
      const accessKey = body.accessKey.trim();
      await service.viewTeam(accessKey);
      return setAccessKey(NextResponse.json({}), accessKey);
    }
    const credentials = readCredentials(body.username, body.password);
    const { accessKey } = await service.recoverAccess(credentials, request.signal);
    return setAccessKey(NextResponse.json({ accessKey }), accessKey);
  });
}

/** DELETE /api/session: sign out. */
export function DELETE(): Promise<Response> {
  return respond(async () => clearAccessKey(NextResponse.json({})));
}
