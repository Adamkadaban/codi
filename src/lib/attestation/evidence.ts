import { createHash } from "node:crypto";

import { AttestationError, verifySnpReport } from "./snp.ts";
import { verifyUvmEndorsement } from "./uvm.ts";

/** Older guest images carry Microsoft's signature forever, including any later found to be flawed. */
export const MINIMUM_GUEST_SVN = 100;

/** Everything needed to check a report offline. Binary fields are base64. */
export interface Evidence {
  report: string;
  runtimeData: string;
  amdCertificateChain: string;
  uvmEndorsement: string;
  securityPolicy: string;
}

export interface ChannelClaims {
  purpose: "coordinated-disclosure/channel/v1";
  nonce: string;
  tlsSpkiSha256: string;
}

export interface GenesisClaims {
  purpose: "coordinated-disclosure/genesis/v1";
  keySpkiSha256: string;
}

export type Claims = ChannelClaims | GenesisClaims;

export interface VerifiedEvidence<C extends Claims> {
  claims: C;
  product: string;
  policySha256: string;
  guestMeasurement: string;
  guestSvn: number;
}

export interface AttestationResponse {
  mode: "tee" | "local";
  channel: Evidence | null;
  genesis: Evidence | null;
}

export function encodeClaims(claims: Claims): Buffer {
  return Buffer.from(JSON.stringify(claims), "utf8");
}

/**
 * Verifies evidence end to end: genuine AMD hardware, Microsoft-endorsed guest, production (non-debug)
 * mode, and that the report covers both the given security policy and the claims.
 */
export function verifyEvidence<P extends Claims["purpose"]>(
  evidence: Evidence,
  purpose: P,
): VerifiedEvidence<Extract<Claims, { purpose: P }>> {
  const report = verifySnpReport(decode(evidence.report), evidence.amdCertificateChain);
  if (report.debuggable) throw new AttestationError("Guest allows host debugging");
  if (report.migratable) throw new AttestationError("Guest can be moved by the host");
  if (report.vmpl !== 0) throw new AttestationError(`Unexpected VMPL ${report.vmpl}`);

  const endorsement = verifyUvmEndorsement(decode(evidence.uvmEndorsement));
  if (endorsement.launchMeasurement !== report.measurement) {
    throw new AttestationError("Guest measurement is not the one Microsoft endorsed");
  }

  if (!(endorsement.guestSvn >= MINIMUM_GUEST_SVN)) {
    throw new AttestationError(`Guest OS is outdated (security version ${endorsement.guestSvn})`);
  }

  const policySha256 = sha256(decode(evidence.securityPolicy)).toString("hex");
  if (policySha256 !== report.hostData) {
    throw new AttestationError("Report does not cover the supplied security policy");
  }

  const runtimeData = decode(evidence.runtimeData);
  const expectedReportData = Buffer.concat([sha256(runtimeData), Buffer.alloc(32)]);
  if (!expectedReportData.equals(report.reportData)) {
    throw new AttestationError("Report does not cover the supplied claims");
  }
  const claims = JSON.parse(runtimeData.toString("utf8")) as Claims;
  if (claims.purpose !== purpose) {
    throw new AttestationError(`Evidence was issued for something other than ${purpose}`);
  }

  return {
    claims: claims as Extract<Claims, { purpose: P }>,
    product: report.product,
    policySha256,
    guestMeasurement: report.measurement,
    guestSvn: endorsement.guestSvn,
  };
}

function decode(value: string): Buffer {
  return Buffer.from(value, "base64");
}

function sha256(data: Buffer): Buffer {
  return createHash("sha256").update(data).digest();
}
