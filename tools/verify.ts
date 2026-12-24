import { X509Certificate, createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import https from "node:https";
import path from "node:path";
import type { TLSSocket } from "node:tls";
import { parseArgs } from "node:util";

import { verifyEvidence, type AttestationResponse } from "../src/lib/attestation/evidence.ts";
import { readPolicySettings } from "../src/lib/attestation/policy.ts";
import { AttestationError, spkiSha256 } from "../src/lib/attestation/snp.ts";
import { REPOSITORY } from "../src/lib/site.ts";
import { startPinnedProxy } from "./pinned-proxy.ts";
import { findPolicyFile, findRebuiltCommit } from "./published.ts";

/** Where deployments publish their policy, in this clone. */
const DEPLOYMENTS = path.join(import.meta.dirname, "../deployments");

const USAGE = `Usage: node tools/verify.ts <https-url> [options]

Verifies that a server runs on genuine AMD SEV-SNP hardware under the expected security policy, and
that TLS terminates inside the attested container. Requires Node.js 24+ (zero external dependencies).

  --policy <file>         Security policy to expect. By default, the one in deployments/ for this address
  --policy-sha256 <hex>   Or its expected SHA-256 digest
  --check-only            Exit after verification instead of starting the local key-pinned proxy
  --print-policy          Print the decoded security policy reported by the server`;

interface Fetched {
  body: AttestationResponse;
  tlsSpkiSha256: string;
  publiclyTrusted: boolean;
}

function fetchAttestation(origin: URL, nonce: string): Promise<Fetched> {
  const url = new URL(`/api/attest?nonce=${nonce}`, origin);
  return new Promise((resolve, reject) => {
    // The attestation below is what authenticates the server, so an untrusted certificate is reported, not fatal.
    const request = https.get(url, { rejectUnauthorized: false, agent: false }, (response) => {
      const socket = response.socket as TLSSocket;
      const certificate = new X509Certificate(socket.getPeerCertificate().raw);
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        if (response.statusCode !== 200) {
          reject(new Error(`Server answered ${response.statusCode}`));
          return;
        }
        resolve({
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as AttestationResponse,
          tlsSpkiSha256: spkiSha256(certificate),
          publiclyTrusted: socket.authorized,
        });
      });
    });
    request.setTimeout(30_000, () => request.destroy(new Error("Timed out")));
    request.on("error", reject);
  });
}

function expectedPolicyHash(
  options: { policy?: string; "policy-sha256"?: string },
  hostname: string,
): string | null {
  if (options["policy-sha256"]) return options["policy-sha256"].toLowerCase();
  const file = options.policy ?? findPolicyFile(hostname, DEPLOYMENTS);
  if (!file) return null;
  const policy = Buffer.from(readFileSync(file, "utf8").trim(), "base64");
  return createHash("sha256").update(policy).digest("hex");
}

/** Removes control characters, so a hostile server cannot forge results with terminal escapes. */
function print(text: string): void {
  console.log(text.replace(/[^\x20-\x7e\n]/g, "?"));
}

/** Says which source the policy comes from. That relies on GitHub and the repository owner, so it is not a check. */
async function printSource(policySha256: string): Promise<void> {
  try {
    const commit = await findRebuiltCommit(policySha256);
    print(
      commit
        ? `  info  GitHub Actions rebuilt this policy from ${REPOSITORY}/tree/${commit}`
        : "  note  GitHub Actions has not rebuilt this policy, so it could come from other source code. See docs/reproducible-builds.md.",
    );
  } catch (error) {
    print(`  note  Could not ask GitHub about the source: ${String(error)}`);
  }
}

const pass = (message: string) => print(`  ok    ${message}`);

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      policy: { type: "string" },
      "policy-sha256": { type: "string" },
      "check-only": { type: "boolean", default: false },
      "print-policy": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help || positionals.length !== 1) {
    print(USAGE);
    process.exitCode = values.help ? 0 : 2;
    return;
  }

  const origin = new URL(positionals[0]);
  const nonce = randomBytes(32).toString("base64url");
  const { body, tlsSpkiSha256, publiclyTrusted } = await fetchAttestation(origin, nonce);
  if (body.mode !== "tee" || !body.channel || !body.genesis) {
    throw new AttestationError("Server is not running in a confidential container");
  }

  const channel = verifyEvidence(body.channel, "coordinated-disclosure/channel/v1");
  pass(`Genuine AMD SEV-SNP hardware (${channel.product}), debugging disabled`);
  pass(`Guest OS endorsed by Microsoft (security version ${channel.guestSvn})`);
  if (channel.claims.nonce !== nonce) throw new AttestationError("Stale report: nonce mismatch");
  pass("Fresh attestation report (nonce verified)");
  if (channel.claims.tlsSpkiSha256 !== tlsSpkiSha256) {
    throw new AttestationError(
      "TLS connection does not terminate inside the attested container: key mismatch",
    );
  }
  pass("TLS connection terminates inside the attested container");

  const genesis = verifyEvidence(body.genesis, "coordinated-disclosure/genesis/v1");
  if (genesis.policySha256 !== channel.policySha256) {
    throw new AttestationError("Storage key was generated under a different security policy");
  }
  pass("Storage key generated inside the TEE under the same security policy");

  const policy = Buffer.from(body.channel.securityPolicy, "base64").toString("utf8");
  if (values["print-policy"]) {
    print(`\n${policy}\n`);
  }
  const settings = readPolicySettings(policy);
  pass("Policy has no extra commands, settings or access");
  print(`  info  Season profile "${settings.CD_PROFILE}", CPTC portal ${settings.CD_PORTAL_URL}`);
  const expected = expectedPolicyHash(values, origin.hostname);
  if (!expected) {
    print(`  ??    Running policy ${channel.policySha256}`);
    print(
      "\nINCOMPLETE: this clone has no policy for that address, so it is unknown which code is running.",
    );
    print("Run git pull, or pass --policy or --policy-sha256.");
    process.exitCode = 3;
    return;
  }
  if (expected !== channel.policySha256) {
    throw new AttestationError(
      `Different code is running.\n        expected ${expected}\n        running  ${channel.policySha256}\n        If this clone is old, run git pull and try again.`,
    );
  }
  pass(`Running expected security policy (${channel.policySha256})`);
  await printSource(channel.policySha256);
  if (!publiclyTrusted) {
    print("  note  Browsers will warn: the TLS certificate is not publicly trusted yet.");
  }
  print("\nVERIFIED");
  if (!values["check-only"]) {
    const { url } = await startPinnedProxy(origin, tlsSpkiSha256);
    print(
      `\nLocal key-pinned proxy listening at ${url}. Open this URL in your browser (Ctrl+C to exit).`,
    );
  }
}

main().catch((error: unknown) => {
  print(`  FAIL  ${error instanceof Error ? error.message : String(error)}`);
  print("\nNOT VERIFIED. Do not enter credentials or upload documents.");
  process.exitCode = 1;
});
