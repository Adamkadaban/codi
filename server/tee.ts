import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import {
  encodeClaims,
  verifyEvidence,
  type Claims,
  type Evidence,
} from "../src/lib/attestation/evidence.ts";

const run = promisify(execFile);

const REPORT_BINARY = "/usr/local/bin/snp-report";
const REPORT_TIMEOUT_MS = 30_000;
const SKR_BINARY = "/usr/local/bin/skr";
const SKR_PORT = 8080;
const SKR_URL = `http://localhost:${SKR_PORT}`;
const STARTUP_TIMEOUT_MS = 60_000;

type Collateral = Omit<Evidence, "report" | "runtimeData">;

export interface PrivateRsaJwk {
  n: string;
  e: string;
  d: string;
}

/** Talks to the SEV-SNP hardware, which only root can do. What opens uploads and web pages runs as other users. */
export class Tee {
  readonly policySha256: string;
  private readonly collateral: Collateral;

  private constructor(collateral: Collateral, policySha256: string) {
    this.collateral = collateral;
    this.policySha256 = policySha256;
  }

  /** Proves to ourselves that we are attestable before touching any secret. */
  static async start(): Promise<Tee> {
    await reserveDevices();
    const collateral = await readCollateral();
    const purpose = "coordinated-disclosure/channel/v1";
    const evidence = await requestEvidence(collateral, {
      purpose,
      nonce: "boot-self-check",
      tlsSpkiSha256: "",
    });
    return new Tee(collateral, verifyEvidence(evidence, purpose).policySha256);
  }

  attest(claims: Claims): Promise<Evidence> {
    return requestEvidence(this.collateral, claims);
  }

  /**
   * Asks Key Vault to release a key to this TEE; Key Vault enforces the key's release policy. Microsoft's `skr` does
   * that, but it answers anyone in the container, so it only runs for this one request, before the app starts.
   */
  async releaseKey(vaultHost: string, maaHost: string, name: string): Promise<PrivateRsaJwk> {
    const skr = spawn(SKR_BINARY, ["-port", String(SKR_PORT), "-loglevel", "warning"], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    const exit = once(skr, "exit");
    try {
      await waitUntilReady();
      const { key } = await post<{ key: string }>("/key/release", {
        maa_endpoint: maaHost,
        akv_endpoint: vaultHost,
        kid: name,
      });
      return JSON.parse(key) as PrivateRsaJwk;
    } finally {
      skr.kill("SIGKILL");
      await exit;
    }
  }
}

async function reserveDevices(): Promise<void> {
  for (const device of ["/dev/sev-guest", "/dev/sev"]) {
    if (existsSync(device)) await chmod(device, 0o600);
  }
}

async function requestEvidence(collateral: Collateral, claims: Claims): Promise<Evidence> {
  const runtimeData = encodeClaims(claims);
  const digest = createHash("sha256").update(runtimeData).digest();
  const reportData = Buffer.concat([digest, Buffer.alloc(32)]).toString("hex");
  const { stdout } = await run(REPORT_BINARY, [reportData], { timeout: REPORT_TIMEOUT_MS });
  return {
    report: Buffer.from(stdout, "hex").toString("base64"),
    runtimeData: runtimeData.toString("base64"),
    ...collateral,
  };
}

async function post<T>(route: string, body: Record<string, string>): Promise<T> {
  const response = await fetch(SKR_URL + route, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const payload = (await response.json()) as T & { error?: unknown };
  if (!response.ok) {
    throw new Error(`skr ${route} failed (${response.status}): ${JSON.stringify(payload.error)}`);
  }
  return payload;
}

async function waitUntilReady(): Promise<void> {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const response = await fetch(`${SKR_URL}/status`, {
      signal: AbortSignal.timeout(2000),
    }).catch(() => null);
    if (response?.ok) return;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error("skr did not become ready");
}

async function readCollateral(): Promise<Collateral> {
  const directory = process.env.UVM_SECURITY_CONTEXT_DIR ?? (await findSecurityContext());
  const read = async (name: string) => (await readFile(path.join(directory, name), "utf8")).trim();

  const [hostCertificates, uvmEndorsement, securityPolicy] = await Promise.all([
    read("host-amd-cert-base64"),
    read("reference-info-base64"),
    read("security-policy-base64"),
  ]);
  const { vcekCert, certificateChain } = JSON.parse(
    Buffer.from(hostCertificates, "base64").toString("utf8"),
  ) as { vcekCert: string; certificateChain: string };
  return { amdCertificateChain: vcekCert + certificateChain, uvmEndorsement, securityPolicy };
}

async function findSecurityContext(): Promise<string> {
  const entry = (await readdir("/")).find((name) => name.startsWith("security-context-"));
  if (!entry) throw new Error("No confidential container security context found");
  return `/${entry}`;
}
