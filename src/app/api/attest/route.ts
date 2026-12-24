import { NextResponse } from "next/server";

import type { AttestationResponse } from "@/lib/attestation/evidence";

export const dynamic = "force-dynamic";

/** GET /api/attest: only reached without the supervisor, so it always reports that nothing is attested. */
export function GET(): Response {
  const body: AttestationResponse = { mode: "local", channel: null, genesis: null };
  return NextResponse.json(body);
}
