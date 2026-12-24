import { KeyObject, X509Certificate, sign, webcrypto } from "node:crypto";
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

  /** A certificate like Fulcio's, from an authority of our own, with what GitHub would vouch for. */
  async function issue(claims: Record<number, string>) {
    x509.cryptoProvider.set(webcrypto as Crypto);
    const signingAlgorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
    const newKeys = async () =>
      (await webcrypto.subtle.generateKey(signingAlgorithm, true, [
        "sign",
        "verify",
      ])) as CryptoKeyPair;
    const authorityKeys = await newKeys();
    const authority = await x509.X509CertificateGenerator.createSelfSigned({
      name: "O=sigstore.dev, CN=sigstore-intermediate",
      signingAlgorithm,
      keys: authorityKeys,
    });
    const keys = await newKeys();
    const extensions = Object.entries(claims).map(([number, value]) => {
      const text = Buffer.from(value);
      const length = text.length < 0x80 ? [text.length] : [0x81, text.length];
      const encoded = Buffer.concat([Buffer.from([0x0c, ...length]), text]);
      return new x509.Extension(`1.3.6.1.4.1.57264.1.${number}`, false, encoded);
    });
    const signer = `${CODI}/.github/workflows/rebuild-deployment.yml@refs/heads/main`;
    const certificate = await x509.X509CertificateGenerator.create({
      subject: "CN=workflow",
      issuer: authority.subject,
      signingAlgorithm,
      signingKey: authorityKeys.privateKey,
      publicKey: keys.publicKey,
      extensions: [
        new x509.SubjectAlternativeNameExtension([{ type: "url", value: signer }]),
        ...extensions,
      ],
    });
    const { payload, payloadType } = genuine.dsseEnvelope;
    const content = Buffer.from(payload, "base64");
    const header = `DSSEv1 ${payloadType.length} ${payloadType} ${content.length} `;
    const key = KeyObject.from(keys.privateKey);
    const sig = sign("sha256", Buffer.concat([Buffer.from(header), content]), key);
    const statement = {
      dsseEnvelope: { ...genuine.dsseEnvelope, signatures: [{ sig: sig.toString("base64") }] },
      verificationMaterial: {
        certificate: { rawBytes: Buffer.from(certificate.rawData).toString("base64") },
      },
    };
    return { statement, authority: new X509Certificate(Buffer.from(authority.rawData)) };
  }

  const CODI = "https://github.com/Adamkadaban/codi";
  const fromMain = {
    8: "https://token.actions.githubusercontent.com",
    11: "github-hosted",
    12: CODI,
    14: "refs/heads/main",
    18: `${CODI}/.github/workflows/rebuild.yml@refs/heads/main`,
  };

  it("refuses a certificate from anyone but Sigstore", async () => {
    const { statement, authority } = await issue(fromMain);
    expect(rebuiltCommit(statement, POLICY, authority)).toBe(COMMIT);
    expect(rebuiltCommit(statement, POLICY)).toBeNull();
  });

  it.each([
    ["another branch that calls the workflow on main", { 14: "refs/heads/throwaway" }],
    ["another repository that calls it", { 12: "https://github.com/evil/codi" }],
    ["another workflow", { 18: `${CODI}/.github/workflows/evil.yml@refs/heads/main` }],
    ["the operator's own runner", { 11: "self-hosted" }],
    ["another identity provider", { 8: "https://token.actions.githubusercontent.com.evil" }],
  ])("refuses a statement from %s", async (_who, change) => {
    const { statement, authority } = await issue({ ...fromMain, ...change });
    expect(rebuiltCommit(statement, POLICY, authority)).toBeNull();
  });
});
