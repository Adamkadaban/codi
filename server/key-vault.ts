import type { KeyObject } from "node:crypto";

import { MINIMUM_GUEST_SVN } from "../src/lib/attestation/evidence.ts";
import type { ManagedIdentity } from "../src/lib/storage/managed-identity.ts";

const API_VERSION = "7.4";
/** The version Microsoft endorsed; the top-level "guestsvn" claim is an unrelated field of the AMD report. */
const GUEST_SVN_CLAIM = "x-ms-sevsnpvm-uvm-endorsement.x-ms-sevsnpvm-guestsvn-int";
const SCOPE = "https://vault.azure.net/.default";

/** Minimal Key Vault client for the one key this app owns. */
export class KeyVault {
  readonly host: string;
  private readonly identity: ManagedIdentity;

  constructor(vaultName: string, identity: ManagedIdentity) {
    this.host = `${vaultName}.vault.azure.net`;
    this.identity = identity;
  }

  async hasKey(name: string): Promise<boolean> {
    const response = await this.request("GET", name);
    if (response.status === 404) return false;
    if (!response.ok) throw await failure("read", response);
    return true;
  }

  /** Imports a private key that Key Vault will only ever release to a TEE running `policySha256`. */
  async importReleasableKey(
    name: string,
    key: KeyObject,
    maaHost: string,
    policySha256: string,
  ): Promise<void> {
    const releasePolicy = {
      version: "1.0.0",
      anyOf: [
        {
          authority: `https://${maaHost}`,
          allOf: [
            { claim: "x-ms-attestation-type", equals: "sevsnpvm" },
            { claim: "x-ms-compliance-status", equals: "azure-compliant-uvm" },
            { claim: "x-ms-sevsnpvm-is-debuggable", equals: "false" },
            { claim: "x-ms-sevsnpvm-migration-allowed", equals: "false" },
            { claim: GUEST_SVN_CLAIM, greaterOrEquals: MINIMUM_GUEST_SVN },
            { claim: "x-ms-sevsnpvm-hostdata", equals: policySha256 },
          ],
        },
      ],
    };
    const response = await this.request("PUT", name, {
      key: { ...key.export({ format: "jwk" }), key_ops: ["encrypt", "decrypt"] },
      hsm: true,
      attributes: { enabled: true, exportable: true },
      release_policy: {
        contentType: "application/json; charset=utf-8",
        data: Buffer.from(JSON.stringify(releasePolicy)).toString("base64url"),
        immutable: true,
      },
    });
    if (!response.ok) throw await failure("import", response);
  }

  private async request(method: string, name: string, body?: unknown): Promise<Response> {
    const { token } = await this.identity.getToken(SCOPE);
    return fetch(`https://${this.host}/keys/${name}?api-version=${API_VERSION}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  }
}

async function failure(action: string, response: Response): Promise<Error> {
  const body = (await response.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string };
  };
  const reason = `${body.error?.code ?? ""} ${body.error?.message ?? ""}`.trim();
  return new Error(`Key Vault ${action} failed (${response.status}): ${reason}`);
}
