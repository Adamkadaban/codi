import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { decodeCbor } from "@/lib/attestation/cbor";
import { verifyEvidence, type AttestationResponse } from "@/lib/attestation/evidence";
import { AttestationError, parseSnpReport, verifySnpReport } from "@/lib/attestation/snp";
import { verifyUvmEndorsement } from "@/lib/attestation/uvm";

/** Real hardware evidence from microsoft/confidential-sidecar-containers (MIT). */
const fixture = (name: string) =>
  readFileSync(path.join(import.meta.dirname, "../fixtures/attestation", name));

const report = fixture("report.bin");
const certificates = JSON.parse(fixture("host-amd-cert.json").toString("utf8")) as {
  vcekCert: string;
  certificateChain: string;
};
const chain = certificates.vcekCert + certificates.certificateChain;
const endorsement = fixture("uvm-reference-info.cose");

function flipByte(data: Buffer, offset: number): Buffer {
  const copy = Buffer.from(data);
  copy[offset] ^= 1;
  return copy;
}

describe("verifySnpReport", () => {
  it("accepts a genuine report", () => {
    expect(verifySnpReport(report, chain)).toMatchObject({ product: "Milan", debuggable: false });
  });

  it.each([
    ["report data", 0x50],
    ["measurement", 0x90],
    ["host data", 0xc0],
    ["guest policy", 0x0a],
    ["signature", 0x2a0],
  ])("rejects a report with modified %s", (_field, offset) => {
    expect(() => verifySnpReport(flipByte(report, offset), chain)).toThrow(AttestationError);
  });

  it("rejects a chain that does not end at an AMD root", () => {
    const [vcek, ask] = chain.match(/-----BEGIN[\s\S]+?END CERTIFICATE-----/g)!;
    expect(() => verifySnpReport(report, [vcek, ask, ask].join("\n"))).toThrow(/AMD root/);
    expect(() => verifySnpReport(report, certificates.vcekCert)).toThrow(AttestationError);
  });
});

describe("verifyUvmEndorsement", () => {
  it("matches the measurement in the hardware report", () => {
    expect(verifyUvmEndorsement(endorsement).launchMeasurement).toBe(
      parseSnpReport(report).measurement,
    );
  });

  it("checks the signature before trusting or repeating any other field", () => {
    const offset = endorsement.indexOf("ContainerPlat-AMD-UVM");
    expect(offset).toBeGreaterThan(0);
    expect(() => verifyUvmEndorsement(flipByte(endorsement, offset))).toThrow(
      "UVM endorsement signature is invalid",
    );
  });

  it("rejects a modified measurement", () => {
    const measurement = Buffer.from(parseSnpReport(report).measurement);
    const offset = endorsement.indexOf(measurement);
    expect(offset).toBeGreaterThan(0);
    expect(() => verifyUvmEndorsement(flipByte(endorsement, offset))).toThrow(/signature/);
  });
});

describe("verifyEvidence", () => {
  /** Captured from a live deployment of this app on Azure confidential ACI. */
  const live = JSON.parse(fixture("live-response.json").toString("utf8")) as AttestationResponse;
  const channel = live.channel!;
  const genesis = live.genesis!;

  it("accepts live evidence and returns what it vouches for", () => {
    const verified = verifyEvidence(channel, "coordinated-disclosure/channel/v1");
    expect(verified.claims.nonce).toBe("fixture-nonce-0123456789");
    expect(verified.policySha256).toBe(
      verifyEvidence(genesis, "coordinated-disclosure/genesis/v1").policySha256,
    );
  });

  it("rejects claims or a policy the hardware did not sign", () => {
    const forgedClaims = Buffer.from(
      Buffer.from(channel.runtimeData, "base64")
        .toString()
        .replace("fixture-nonce", "another-nonce"),
    ).toString("base64");
    const purpose = "coordinated-disclosure/channel/v1";
    expect(() => verifyEvidence({ ...channel, runtimeData: forgedClaims }, purpose)).toThrow(
      /claims/,
    );
    const forgedPolicy = Buffer.from("package policy").toString("base64");
    expect(() => verifyEvidence({ ...channel, securityPolicy: forgedPolicy }, purpose)).toThrow(
      /policy/,
    );
  });

  it("does not let evidence for one purpose stand in for another", () => {
    expect(() => verifyEvidence(channel, "coordinated-disclosure/genesis/v1")).toThrow(
      /something other/,
    );
  });

  it("rejects an outdated guest, even though Microsoft once signed it", () => {
    const outdated = {
      ...channel,
      report: report.toString("base64"),
      amdCertificateChain: chain,
      uvmEndorsement: endorsement.toString("base64"),
    };
    expect(() => verifyEvidence(outdated, "coordinated-disclosure/channel/v1")).toThrow(/outdated/);
  });
});

describe("decodeCbor", () => {
  it("rejects truncated, trailing and deeply nested input", () => {
    expect(() => decodeCbor(Buffer.from([0x43, 1, 2]))).toThrow(RangeError);
    expect(() => decodeCbor(Buffer.from([1, 1]))).toThrow(RangeError);
    expect(() => decodeCbor(Buffer.alloc(100, 0x81))).toThrow(RangeError);
  });
});
