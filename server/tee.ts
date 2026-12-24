import { spawn, type ChildProcess } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import {
  encodeClaims,
  verifyEvidence,
  type Claims,
  type Evidence,
} from "../src/lib/attestation/evidence.ts";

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

/** Talks to the SEV-SNP hardware through Microsoft's `skr` tool, run as a child process on loopback. */
export class Tee {
  readonly policySha256: string;
  private readonly child: ChildProcess;
  private readonly collateral: Collateral;

  private constructor(child: ChildProcess, collateral: Collateral, policySha256: string) {
    this.child = child;
    this.collateral = collateral;
    this.policySha256 = policySha256;
  }

  /** Starts `skr` and proves to ourselves that we are attestable before touching any secret. */
  static async start(onUnexpectedExit: (code: number | null) => void): Promise<Tee> {
    const collateral = await readCollateral();
    const child = spawn(SKR_BINARY, ["-port", String(SKR_PORT), "-loglevel", "warning"], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    child.once("exit", onUnexpectedExit);
    await waitUntilReady();

    const purpose = "coordinated-disclosure/channel/v1";
    const evidence = await requestEvidence(collateral, {
      purpose,
      nonce: "boot-self-check",
      tlsSpkiSha256: "",
    });
    return new Tee(child, collateral, verifyEvidence(evidence, purpose).policySha256);
  }

  stop(): void {
    this.child.removeAllListeners("exit");
    this.child.kill("SIGTERM");
  }

  attest(claims: Claims): Promise<Evidence> {
    return requestEvidence(this.collateral, claims);
  }

  /** Asks Key Vault to release a key to this TEE; Key Vault enforces the key's release policy. */
  async releaseKey(vaultHost: string, maaHost: string, name: string): Promise<PrivateRsaJwk> {
    const { key } = await post<{ key: string }>("/key/release", {
      maa_endpoint: maaHost,
      akv_endpoint: vaultHost,
      kid: name,
    });
    return JSON.parse(key) as PrivateRsaJwk;
  }
}

async function requestEvidence(collateral: Collateral, claims: Claims): Promise<Evidence> {
  const runtimeData = encodeClaims(claims).toString("base64");
  const { report } = await post<{ report: string }>("/attest/raw", { runtime_data: runtimeData });
  return {
    report: Buffer.from(report, "hex").toString("base64"),
    runtimeData,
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
