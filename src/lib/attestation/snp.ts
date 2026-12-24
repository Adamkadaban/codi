import { X509Certificate, createHash, verify } from "node:crypto";

/** SHA-256 of the SubjectPublicKeyInfo of AMD's root keys, from https://kdsintf.amd.com/vcek/v1/{product}/cert_chain */
const AMD_ROOT_SPKI_SHA256: Record<string, string> = {
  "9f056bee44377e29308cb5ffa895bdfb62d18881fa6bed8d6f075b0204089cb9": "Milan",
  "429a69c9422aa258ee4d8db5fcda9c6470ef15f8cd5a9cebd6cbc7d90b863831": "Genoa",
  "4f125410563a2ab9a50356f9243f6fe0b6f73de98603f53f90339c70e9d7ad08": "Turin",
};

const REPORT_SIZE = 1184;
const SIGNED_SIZE = 0x2a0;
const SIGNATURE_COMPONENT_SIZE = 72;
const P384_SIZE = 48;
const ECDSA_P384_SHA384 = 1;
const POLICY_MIGRATION_BIT = 1n << 18n;
const POLICY_DEBUG_BIT = 1n << 19n;

export class AttestationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttestationError";
  }
}

export interface SnpReport {
  version: number;
  vmpl: number;
  debuggable: boolean;
  /** Whether the host may name an agent that can read the memory in order to move it to another machine. */
  migratable: boolean;
  reportData: Buffer;
  measurement: string;
  hostData: string;
  chipId: string;
}

/** Decodes the fields of a SEV-SNP attestation report (SEV-SNP Firmware ABI, table 23) without trusting them. */
export function parseSnpReport(raw: Buffer): SnpReport {
  if (raw.length !== REPORT_SIZE) {
    throw new AttestationError(`SNP report must be ${REPORT_SIZE} bytes, got ${raw.length}`);
  }
  return {
    version: raw.readUInt32LE(0x00),
    vmpl: raw.readUInt32LE(0x30),
    debuggable: (raw.readBigUInt64LE(0x08) & POLICY_DEBUG_BIT) !== 0n,
    migratable: (raw.readBigUInt64LE(0x08) & POLICY_MIGRATION_BIT) !== 0n,
    reportData: Buffer.from(raw.subarray(0x50, 0x90)),
    measurement: raw.subarray(0x90, 0xc0).toString("hex"),
    hostData: raw.subarray(0xc0, 0xe0).toString("hex"),
    chipId: raw.subarray(0x1a0, 0x1e0).toString("hex"),
  };
}

function splitPemChain(pem: string): X509Certificate[] {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  return blocks.map((block) => new X509Certificate(block));
}

export function spkiSha256(cert: X509Certificate): string {
  return createHash("sha256")
    .update(cert.publicKey.export({ type: "spki", format: "der" }))
    .digest("hex");
}

/** Proves a report was signed by genuine AMD hardware: report -> VCEK -> ASK -> pinned ARK. */
export function verifySnpReport(raw: Buffer, chainPem: string): SnpReport & { product: string } {
  const report = parseSnpReport(raw);
  const [vcek, ask, ark] = splitPemChain(chainPem);
  if (!vcek || !ask || !ark) {
    throw new AttestationError("AMD certificate chain must contain VCEK, ASK and ARK");
  }

  const product = AMD_ROOT_SPKI_SHA256[spkiSha256(ark)];
  if (!product) throw new AttestationError("Certificate chain does not end at a known AMD root");
  if (!ark.verify(ark.publicKey) || !ask.verify(ark.publicKey) || !vcek.verify(ask.publicKey)) {
    throw new AttestationError("AMD certificate chain signatures are invalid");
  }

  if (raw.readUInt32LE(0x34) !== ECDSA_P384_SHA384) {
    throw new AttestationError("Unsupported SNP report signature algorithm");
  }
  const key = { key: vcek.publicKey, dsaEncoding: "ieee-p1363" as const };
  if (!verify("sha384", raw.subarray(0, SIGNED_SIZE), key, reportSignature(raw))) {
    throw new AttestationError("SNP report signature is invalid");
  }
  return { ...report, product };
}

function reportSignature(raw: Buffer): Buffer {
  const bigEndianComponent = (index: number) => {
    const start = SIGNED_SIZE + index * SIGNATURE_COMPONENT_SIZE;
    return Buffer.from(raw.subarray(start, start + P384_SIZE)).reverse();
  };
  return Buffer.concat([bigEndianComponent(0), bigEndianComponent(1)]);
}
