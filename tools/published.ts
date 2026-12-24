import { X509Certificate, verify } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { REPOSITORY } from "../src/lib/site.ts";

const REPOSITORY_NAME = new URL(REPOSITORY).pathname.slice(1);
const PREDICATE_TYPE = `${REPOSITORY}/rebuild/v1`;
/** Any workflow in the repository can sign statements, but only this one on main compares the builds. */
const SIGNER = `URI:${REPOSITORY}/.github/workflows/rebuild-deployment.yml@refs/heads/main`;
const ISSUER = "https://token.actions.githubusercontent.com";

/** Sigstore's certificate authority, which issues a certificate to a workflow run, from https://github.com/sigstore/root-signing */
const FULCIO = new X509Certificate(`-----BEGIN CERTIFICATE-----
MIICGjCCAaGgAwIBAgIUALnViVfnU0brJasmRkHrn/UnfaQwCgYIKoZIzj0EAwMw
KjEVMBMGA1UEChMMc2lnc3RvcmUuZGV2MREwDwYDVQQDEwhzaWdzdG9yZTAeFw0y
MjA0MTMyMDA2MTVaFw0zMTEwMDUxMzU2NThaMDcxFTATBgNVBAoTDHNpZ3N0b3Jl
LmRldjEeMBwGA1UEAxMVc2lnc3RvcmUtaW50ZXJtZWRpYXRlMHYwEAYHKoZIzj0C
AQYFK4EEACIDYgAE8RVS/ysH+NOvuDZyPIZtilgUF9NlarYpAd9HP1vBBH1U5CV7
7LSS7s0ZiH4nE7Hv7ptS6LvvR/STk798LVgMzLlJ4HeIfF3tHSaexLcYpSASr1kS
0N/RgBJz/9jWCiXno3sweTAOBgNVHQ8BAf8EBAMCAQYwEwYDVR0lBAwwCgYIKwYB
BQUHAwMwEgYDVR0TAQH/BAgwBgEB/wIBADAdBgNVHQ4EFgQU39Ppz1YkEZb5qNjp
KFWixi4YZD8wHwYDVR0jBBgwFoAUWMAeX5FFpWapesyQoZMi0CrFxfowCgYIKoZI
zj0EAwMDZwAwZAIwPCsQK4DYiZYDPIaDi5HFKnfxXx6ASSVmERfsynYBiX2X6SJR
nZU84/9DZdnFvvxmAjBOt6QpBlc4J/0DxvkTCqpclvziL6BCCPnjdlIB3Pu3BxsP
mygUY7Ii2zbdCdliiow=
-----END CERTIFICATE-----`);
const COMMIT = /^[0-9a-f]{40}$/;
const TIMEOUT_MS = 10_000;

/** Finds the policy that was published for a server, by its address. */
export function findPolicyFile(hostname: string, directory: string): string | null {
  if (!existsSync(directory)) return null;
  for (const file of readdirSync(directory).filter((name) => name.endsWith(".json"))) {
    const { settings } = JSON.parse(readFileSync(path.join(directory, file), "utf8")) as {
      settings?: Record<string, string>;
    };
    if (settings?.CD_PUBLIC_HOST === hostname) {
      return path.join(directory, file.replace(/\.json$/, ".policy"));
    }
  }
  return null;
}

interface Bundle {
  dsseEnvelope: { payload: string; payloadType: string; signatures: { sig: string }[] };
  verificationMaterial: { certificate: { rawBytes: string } };
}

/** Asks GitHub from which commit its rebuild workflow got the same policy. Null if it never did. */
export async function findRebuiltCommit(policySha256: string): Promise<string | null> {
  const url = `https://api.github.com/repos/${REPOSITORY_NAME}/attestations/sha256:${policySha256}`;
  const response = await fetch(`${url}?predicate_type=${encodeURIComponent(PREDICATE_TYPE)}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  const { attestations } = (await response.json()) as { attestations: { bundle: Bundle }[] };
  for (const { bundle } of attestations) {
    const commit = rebuiltCommit(bundle, policySha256);
    if (commit) return commit;
  }
  return null;
}

/** Reads a statement that the rebuild workflow signed. Null if someone else did, or if it is about another policy. */
export function rebuiltCommit(
  { dsseEnvelope, verificationMaterial }: Bundle,
  policySha256: string,
): string | null {
  const certificate = new X509Certificate(
    Buffer.from(verificationMaterial.certificate.rawBytes, "base64"),
  );
  const isGenuine = certificate.checkIssued(FULCIO) && certificate.verify(FULCIO.publicKey);
  if (!isGenuine || certificate.subjectAltName !== SIGNER) return null;
  if (!certificate.raw.includes(ISSUER)) return null;

  const payload = Buffer.from(dsseEnvelope.payload, "base64");
  const { payloadType } = dsseEnvelope;
  const header = `DSSEv1 ${payloadType.length} ${payloadType} ${payload.length} `;
  const signature = Buffer.from(dsseEnvelope.signatures[0]?.sig ?? "", "base64");
  const signed = Buffer.concat([Buffer.from(header), payload]);
  if (!verify("sha256", signed, certificate.publicKey, signature)) return null;

  const { subject, predicateType, predicate } = JSON.parse(payload.toString("utf8")) as {
    subject: { digest: { sha256?: string } }[];
    predicateType: string;
    predicate: { commit?: string };
  };
  const isAboutPolicy = subject.some(({ digest }) => digest.sha256 === policySha256);
  if (!isAboutPolicy || predicateType !== PREDICATE_TYPE) return null;
  return COMMIT.test(predicate.commit ?? "") ? predicate.commit! : null;
}
