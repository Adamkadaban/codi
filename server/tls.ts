import {
  X509Certificate,
  createECDH,
  createHash,
  createPrivateKey,
  createPublicKey,
} from "node:crypto";

import { SubjectAlternativeNameExtension, X509CertificateGenerator } from "@peculiar/x509";
import acme from "acme-client";

import { spkiSha256 } from "../src/lib/attestation/snp.ts";
import { deriveKey } from "../src/lib/seal.ts";
import type { StorageBackend } from "../src/lib/storage/backend.ts";

const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;
const SELF_SIGNED_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;
const CERTIFICATE_PATH = "tls/certificate.pem";
const P256_ORDER = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");

export interface TlsIdentity {
  keyPem: string;
  spkiSha256: string;
}

/** Derives a stable P-256 key, so the TLS identity survives restarts without ever being stored. */
export function deriveTlsIdentity(master: Buffer, purpose: string): TlsIdentity {
  const seed = BigInt(`0x${deriveKey(master, purpose).toString("hex")}`);
  const scalar = (seed % (P256_ORDER - 1n)) + 1n;
  const d = Buffer.from(scalar.toString(16).padStart(64, "0"), "hex");
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(d);
  const point = ecdh.getPublicKey();
  const key = createPrivateKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      d: d.toString("base64url"),
      x: point.subarray(1, 33).toString("base64url"),
      y: point.subarray(33, 65).toString("base64url"),
    },
  });
  const spki = createPublicKey(key).export({ type: "spki", format: "der" });
  return {
    keyPem: key.export({ type: "pkcs8", format: "pem" }).toString(),
    spkiSha256: createHash("sha256").update(spki).digest("hex"),
  };
}

/** Lets the site start before a public certificate exists; clients can still pin the attested key. */
export async function selfSignedCertificate(host: string, identity: TlsIdentity): Promise<string> {
  const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
  const pkcs8 = createPrivateKey(identity.keyPem).export({ type: "pkcs8", format: "der" });
  const spki = createPublicKey(identity.keyPem).export({ type: "spki", format: "der" });
  const [privateKey, publicKey] = await Promise.all([
    crypto.subtle.importKey("pkcs8", new Uint8Array(pkcs8), algorithm, false, ["sign"]),
    crypto.subtle.importKey("spki", new Uint8Array(spki), algorithm, true, ["verify"]),
  ]);
  const certificate = await X509CertificateGenerator.createSelfSigned({
    name: `CN=${host}`,
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + SELF_SIGNED_LIFETIME_MS),
    keys: { privateKey, publicKey },
    signingAlgorithm: algorithm,
    extensions: [new SubjectAlternativeNameExtension([{ type: "dns", value: host }])],
  });
  return certificate.toString("pem");
}

export interface ChallengeResponder {
  set(token: string, response: string): void;
  clear(token: string): void;
}

/** Returns the cached public certificate, or obtains one over ACME if it is absent or near expiry. */
export async function obtainCertificate(
  host: string,
  identity: TlsIdentity,
  account: TlsIdentity,
  acmeDirectory: string,
  storage: Pick<StorageBackend, "read" | "write">,
  challenges: ChallengeResponder,
): Promise<string> {
  const cached = await storage.read(CERTIFICATE_PATH);
  if (cached && isUsable(cached.data.toString("utf8"), host, identity, acmeDirectory)) {
    return cached.data.toString("utf8");
  }

  // Otherwise it would wait silently for as long as the service asks when there have been too many requests.
  Object.assign(acme.axios.defaults, { acmeSettings: { retryMaxAttempts: 0 } });
  const client = new acme.Client({ directoryUrl: acmeDirectory, accountKey: account.keyPem });
  const [, csr] = await acme.crypto.createCsr({ altNames: [host] }, identity.keyPem);
  const certificate = await client.auto({
    csr,
    termsOfServiceAgreed: true,
    challengePriority: ["http-01"],
    challengeCreateFn: async (_authz, challenge, keyAuthorization) =>
      challenges.set(challenge.token, keyAuthorization),
    challengeRemoveFn: async (_authz, challenge) => challenges.clear(challenge.token),
  });
  await storage.write(CERTIFICATE_PATH, Buffer.from(certificate));
  return certificate;
}

function isUsable(
  pem: string,
  host: string,
  identity: TlsIdentity,
  acmeDirectory: string,
): boolean {
  const certificate = new X509Certificate(pem);
  return (
    spkiSha256(certificate) === identity.spkiSha256 &&
    certificate.validToDate.getTime() - Date.now() > RENEW_BEFORE_MS &&
    certificate.issuer.includes("STAGING") === acmeDirectory.includes("staging") &&
    certificate.checkHost(host) !== undefined
  );
}
