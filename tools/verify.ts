import { X509Certificate, createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import https from "node:https";
import path from "node:path";
import type { TLSSocket } from "node:tls";
import { parseArgs } from "node:util";

import { verifyEvidence, type AttestationResponse } from "../src/lib/attestation/evidence.ts";
import { readPolicySettings } from "../src/lib/attestation/policy.ts";
import { AttestationError, spkiSha256 } from "../src/lib/attestation/snp.ts";
import { loadConfig } from "../src/lib/config.ts";
import { REPOSITORY } from "../src/lib/site.ts";
import { startPinnedProxy } from "./pinned-proxy.ts";
import { findPolicyFile, findRebuiltCommit } from "./published.ts";

/** Where deployments publish their policy, in this clone. */
const DEPLOYMENTS = path.join(import.meta.dirname, "../deployments");
const CONFIG = path.join(import.meta.dirname, "../config");

const USAGE = `Usage: node tools/verify.ts <https-url> [options]

Verifies that a server runs on genuine AMD SEV-SNP hardware under the expected security policy, and
that TLS terminates inside the attested container. Requires Node.js 24+ (zero external dependencies).

  --policy <file>         Security policy to expect. By default, the one in deployments/ for this address
  --policy-sha256 <hex>   Or its expected SHA-256 digest
  --check-only            Exit after verification instead of starting the local key-pinned proxy
  --print-policy          Print the decoded security policy reported by the server`;

const MAX_RESPONSE_BYTES = 1024 * 1024;
const DEMO_PROFILE = "demo";

interface Fetched {
  body: AttestationResponse;
  tlsSpkiSha256: string;
  publiclyTrusted: boolean;
}

function fetchAttestation(origin: URL, nonce: string): Promise<Fetched> {
  const url = new URL(`/api/attest?nonce=${nonce}`, origin);
  return new Promise<{ raw: string } & Omit<Fetched, "body">>((resolve, reject) => {
    // The attestation below is what authenticates the server, so an untrusted certificate is reported, not fatal.
    const request = https.get(url, { rejectUnauthorized: false, agent: false }, (response) => {
      const socket = response.socket as TLSSocket;
      const certificate = socket.getPeerCertificate().raw;
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) request.destroy(new Error("The answer is too long"));
        else chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => {
        if (response.statusCode !== 200) {
          reject(new Error(`Server answered ${response.statusCode}`));
          return;
        }
        const raw = Buffer.concat(chunks).toString("utf8");
        try {
          const tlsSpkiSha256 = spkiSha256(new X509Certificate(certificate));
          resolve({ raw, tlsSpkiSha256, publiclyTrusted: socket.authorized });
        } catch {
          reject(new Error("The certificate can't be read"));
        }
      });
    });
    request.setTimeout(30_000, () => request.destroy(new Error("Timed out")));
    request.on("error", reject);
  }).then(({ raw, ...connection }) => ({ body: parseAnswer(raw), ...connection }));
}

/** Its own message, because the parser's would quote what the server sent. */
function parseAnswer(raw: string): AttestationResponse {
  try {
    return JSON.parse(raw) as AttestationResponse;
  } catch {
    throw new Error("The server did not send an attestation");
  }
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

/** Looks up which source the policy comes from. That relies on GitHub and the owner of the repository. */
async function findSource(policySha256: string): Promise<string | null> {
  try {
    const commit = await findRebuiltCommit(policySha256);
    if (commit) {
      print(`  info  GitHub Actions rebuilt this policy from ${REPOSITORY}/tree/${commit}`);
      return commit;
    }
    print("  note  GitHub Actions has not rebuilt this policy from the source.");
  } catch (error) {
    print(`  note  Could not ask GitHub about the source: ${String(error)}`);
  }
  return null;
}

/** A demo has a fake portal. Any other server must send passwords to the portal in the published config. */
function checkPortal({ CD_PROFILE: profile, CD_PORTAL_URL: portal }: Record<string, string>): void {
  if (profile === DEMO_PROFILE) {
    print(
      `  note  This is a demo with a fake portal, ${portal}. Don't use real passwords or files.`,
    );
    return;
  }
  if (!/^[a-z0-9-]+$/.test(profile)) throw new AttestationError("Unknown season profile");
  const expected = loadConfig(profile, CONFIG).portal.url;
  if (portal !== expected) {
    throw new AttestationError(`Passwords would go to ${portal} instead of ${expected}`);
  }
  pass(`Passwords go to ${portal}, as config/${profile}.json says`);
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
  checkPortal(settings);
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
  const source = await findSource(channel.policySha256);
  if (!publiclyTrusted) {
    print("  note  Browsers will warn: the TLS certificate is not publicly trusted yet.");
  }
  const isPolicyGiven = Boolean(values.policy ?? values["policy-sha256"]);
  if (!source && !isPolicyGiven) {
    print(
      "\nINCOMPLETE: the server runs what was published, but nobody showed which source that is.",
    );
    print("Rebuild it with docs/reproducible-builds.md, then pass the result with --policy.");
    process.exitCode = 3;
    return;
  }
  print(settings.CD_PROFILE === DEMO_PROFILE ? "\nVERIFIED (demo)" : "\nVERIFIED");
  if (!values["check-only"]) {
    const { url } = await startPinnedProxy(origin, tlsSpkiSha256);
    print(
      `\nLocal key-pinned proxy listening at ${url}. Open this URL in your browser (Ctrl+C to exit).`,
    );
  }
}

/** Every failure ends here, because Node.js would print details that a hostile server can choose. */
function fail(error: unknown): void {
  print(`  FAIL  ${error instanceof Error ? error.message : String(error)}`);
  print("\nNOT VERIFIED. Do not enter credentials or upload documents.");
  process.exit(1);
}

process.on("uncaughtException", fail);
main().catch(fail);
