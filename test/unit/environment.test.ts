import { describe, expect, it } from "vitest";

import { readEnvironment } from "../../server/environment";

const complete = {
  CD_MODE: "tee",
  CD_DEPLOYMENT: "demo",
  CD_PUBLIC_HOST: "cd.example.azurecontainer.io",
  CD_PROFILE: "demo",
  CD_PORTAL_URL: "https://portal.example",
  CD_IDLE_MINUTES: "20",
  CD_STORAGE_ACCOUNT: "cdstorage",
  CD_VAULT_NAME: "cd-vault",
  CD_IDENTITY_CLIENT_ID: "11111111-2222-3333-4444-555555555555",
  CD_MAA_HOST: "sharedeus.eus.attest.azure.net",
  CD_ACME_DIRECTORY: "https://acme-v02.api.letsencrypt.org/directory",
} as unknown as NodeJS.ProcessEnv;

describe("readEnvironment", () => {
  it("accepts a complete environment", () => {
    expect(readEnvironment(complete)).toMatchObject({ mode: "tee", idleMinutes: 20 });
  });

  it.each(Object.keys(complete))("refuses to start when the host drops %s", (name) => {
    expect(() => readEnvironment({ ...complete, [name]: undefined })).toThrow(name);
  });

  it("only lets the demo talk to a portal without encryption", () => {
    const insecure = { ...complete, CD_PORTAL_URL: "http://portal.example" };
    expect(() => readEnvironment(insecure)).not.toThrow();
    expect(() => readEnvironment({ ...insecure, CD_PROFILE: "season" })).toThrow("CD_PORTAL_URL");
  });

  it("refuses an attestation service or certificate authority the operator could control", () => {
    const withValue = (name: string, value: string) => () =>
      readEnvironment({ ...complete, [name]: value });
    expect(withValue("CD_MAA_HOST", "mine.eus.attest.azure.net")).toThrow("CD_MAA_HOST");
    expect(withValue("CD_ACME_DIRECTORY", "https://ca.evil.example/")).toThrow("CD_ACME_DIRECTORY");
  });
});

describe("addresses the operator chooses", () => {
  it("only accepts Microsoft's attestation service and a plain portal address", () => {
    const evil = "https://scoring.cp.tc@evil.example";
    expect(() => readEnvironment({ ...complete, CD_PORTAL_URL: evil })).toThrow("CD_PORTAL_URL");
    const own = "sharedevil.eus.attest.azure.net";
    expect(() => readEnvironment({ ...complete, CD_MAA_HOST: own })).toThrow("CD_MAA_HOST");
  });
});
