import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { AttestationResponse } from "../src/lib/attestation/evidence.ts";
import { AzureStorage } from "../src/lib/storage/azure.ts";
import { ManagedIdentity } from "../src/lib/storage/managed-identity.ts";
import { startApp } from "./app-process.ts";
import { readEnvironment, type LocalEnvironment, type TeeEnvironment } from "./environment.ts";
import { Gateway } from "./gateway.ts";
import { IdleTimer } from "./idle.ts";
import { KeyVault } from "./key-vault.ts";
import { obtainMasterKey } from "./master-key.ts";
import { Tee } from "./tee.ts";
import {
  deriveTlsIdentity,
  obtainCertificate,
  selfSignedCertificate,
  type TlsIdentity,
} from "./tls.ts";

const APP_PORT = 3000;
const APP_UID = 1000;
const RENEWAL_CHECK_MS = 12 * 60 * 60_000;
const CERTIFICATE_RETRY_MS = 10 * 60_000;

interface Trust {
  secret: Buffer;
  attest: (nonce: string, tls: TlsIdentity) => Promise<AttestationResponse>;
  certify: ((gateway: Gateway, tls: TlsIdentity) => Promise<string>) | null;
  stop: () => void;
}

let app: ChildProcess | null = null;
let stopTrust: () => void = () => undefined;

const environment = readEnvironment(process.env);
const trust =
  environment.mode === "tee" ? await establishTrust(environment) : await localTrust(environment);
stopTrust = trust.stop;
const tls = deriveTlsIdentity(trust.secret, "tls/v1");

const idle = new IdleTimer(environment.idleMinutes, () => shutDown("idle", 0));
const gateway = new Gateway(
  {
    publicHost: environment.publicHost,
    appPort: APP_PORT,
    idle,
    attest: (nonce) => trust.attest(nonce, tls),
  },
  { key: tls.keyPem, cert: await selfSignedCertificate(environment.publicHost, tls) },
);

app = await startApp({
  script: path.join(import.meta.dirname, "app", "server.js"),
  port: APP_PORT,
  masterSecret: trust.secret,
  uid: process.getuid?.() === 0 ? APP_UID : undefined,
  onExit: (code) => shutDown(`app exited with ${code}`, 1),
});
await gateway.listen(443, 80);
console.log(`Ready on https://${environment.publicHost} (${environment.mode} mode)`);
void keepCertificateFresh();

process.on("SIGTERM", () => shutDown("SIGTERM", 0));
process.on("SIGINT", () => shutDown("SIGINT", 0));

async function establishTrust(env: TeeEnvironment): Promise<Trust> {
  const tee = await Tee.start((code) => shutDown(`skr exited with ${code}`, 1));
  const identity = new ManagedIdentity(env.identityClientId);
  const storage = new AzureStorage(env.storageAccount, identity);
  const vault = new KeyVault(env.vaultName, identity);
  const { secret, genesis } = await obtainMasterKey(tee, vault, storage, env.maaHost);
  return {
    secret,
    attest: async (nonce, { spkiSha256 }) => ({
      mode: "tee",
      genesis,
      channel: await tee.attest({
        purpose: "coordinated-disclosure/channel/v1",
        nonce,
        tlsSpkiSha256: spkiSha256,
      }),
    }),
    certify: (responder, identityKey) =>
      obtainCertificate(
        env.publicHost,
        identityKey,
        deriveTlsIdentity(secret, "acme-account/v1"),
        env.acmeDirectory,
        storage,
        responder,
      ),
    stop: () => tee.stop(),
  };
}

/** Runs the same stack without hardware protection, for testing the container on a workstation. */
async function localTrust(env: LocalEnvironment): Promise<Trust> {
  console.warn("LOCAL MODE: nothing is attested and the operator can read everything.");
  const file = path.join(env.dataDir, ".local-secret");
  let secret = await readFile(file).catch(() => null);
  if (!secret) {
    secret = randomBytes(32);
    await mkdir(env.dataDir, { recursive: true });
    await writeFile(file, secret, { mode: 0o600 });
  }
  return {
    secret,
    attest: async () => ({ mode: "local", channel: null, genesis: null }),
    certify: null,
    stop: () => undefined,
  };
}

async function keepCertificateFresh(): Promise<void> {
  if (!trust.certify) return;
  let delay = RENEWAL_CHECK_MS;
  try {
    gateway.useCertificate({ key: tls.keyPem, cert: await trust.certify(gateway, tls) });
    console.log("Public certificate installed");
  } catch (error) {
    console.error("Certificate request failed:", error instanceof Error ? error.message : error);
    delay = CERTIFICATE_RETRY_MS;
  }
  setTimeout(() => void keepCertificateFresh(), delay).unref();
}

function shutDown(reason: string, code: number): never {
  console.log(`Stopping: ${reason}`);
  app?.removeAllListeners("exit");
  app?.kill("SIGTERM");
  stopTrust();
  process.exit(code);
}
