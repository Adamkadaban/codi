import { webcrypto } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import * as x509 from "@peculiar/x509";
import { describe, expect, it } from "vitest";

import { findPolicyFile, rebuiltCommit } from "../../tools/published";

describe("findPolicyFile", () => {
  it("finds the policy of exactly that address, or nothing", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "cd-published-"));
    for (const name of ["one", "two"]) {
      const settings = { CD_PUBLIC_HOST: `${name}.example` };
      writeFileSync(path.join(directory, `${name}.json`), JSON.stringify({ settings }));
    }
    expect(findPolicyFile("two.example", directory)).toBe(path.join(directory, "two.policy"));
    expect(findPolicyFile("evil-two.example", directory)).toBeNull();
    expect(findPolicyFile("two.example", path.join(directory, "missing"))).toBeNull();
  });
});

describe("rebuiltCommit", () => {
  const POLICY = "ad8f130d104ebc0fe98126929995def2bf3462ffa0936691d9666785c265ef99";
  const COMMIT = "6a8dea42833b5fb2deb59e47f8e35b60cf36fe08";
  const genuine = JSON.parse(
    readFileSync(
      path.join(import.meta.dirname, "../fixtures/attestation/rebuild-statement.json"),
      "utf8",
    ),
  ) as Parameters<typeof rebuiltCommit>[0];

  it("reads the commit from a statement that GitHub signed for this policy only", () => {
    expect(rebuiltCommit(genuine, POLICY)).toBe(COMMIT);
    expect(rebuiltCommit(genuine, "0".repeat(64))).toBeNull();
  });

  it("refuses a statement that was changed after signing", () => {
    const text = Buffer.from(genuine.dsseEnvelope.payload, "base64").toString("utf8");
    const payload = Buffer.from(text.replace(COMMIT, "f".repeat(40))).toString("base64");
    const changed = { ...genuine, dsseEnvelope: { ...genuine.dsseEnvelope, payload } };
    expect(payload).not.toBe(genuine.dsseEnvelope.payload);
    expect(rebuiltCommit(changed, POLICY)).toBeNull();
  });

  it("refuses a certificate that only claims to be the workflow", async () => {
    x509.cryptoProvider.set(webcrypto as Crypto);
    const signingAlgorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
    const keys = await webcrypto.subtle.generateKey(signingAlgorithm, true, ["sign", "verify"]);
    const signer =
      "https://github.com/Adamkadaban/codi/.github/workflows/rebuild-deployment.yml@refs/heads/main";
    const forged = await x509.X509CertificateGenerator.createSelfSigned({
      name: "O=sigstore.dev, CN=sigstore-intermediate",
      signingAlgorithm,
      keys: keys as CryptoKeyPair,
      extensions: [new x509.SubjectAlternativeNameExtension([{ type: "url", value: signer }])],
    });
    const certificate = { rawBytes: Buffer.from(forged.rawData).toString("base64") };
    expect(rebuiltCommit({ ...genuine, verificationMaterial: { certificate } }, POLICY)).toBeNull();
  });
});
