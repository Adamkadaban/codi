import { NextResponse } from "next/server";

import { respond } from "@/lib/http/respond";
import { getRuntime } from "@/lib/http/runtime";

export const dynamic = "force-dynamic";

/** GET /api/status: public submission progress. */
export function GET(): Promise<Response> {
  return respond(async () => NextResponse.json(await getRuntime().service.progress()));
}
