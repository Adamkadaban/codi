import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { checkInWorker } from "../checks/check-in-worker.ts";
import { loadConfig } from "../config.ts";
import { KeyVaultLedger } from "../ledger/key-vault-store.ts";
import { LocalLedger } from "../ledger/local-store.ts";
import type { LedgerStore } from "../ledger/store.ts";
import { fetchPortal } from "../portal.ts";
import { editInWorker, redactInWorker } from "../redaction/redact-in-worker.ts";
import { AzureStorage } from "../storage/azure.ts";
import type { StorageBackend } from "../storage/backend.ts";
import { LocalStorage } from "../storage/local.ts";
import { ManagedIdentity } from "../storage/managed-identity.ts";
import { SubmissionService } from "../submissions/service.ts";
import type { CompetitionConfig } from "../types.ts";

/** What visitors must be warned about, if anything. */
export type Warning = "unprotected" | "demo" | null;

export function currentWarning(): Warning {
  if (process.env.CD_MODE !== "tee") return "unprotected";
  return process.env.CD_PROFILE === DEMO_PROFILE ? "demo" : null;
}

export interface Runtime {
  competition: CompetitionConfig;
  service: SubmissionService;
}

const DEMO_PROFILE = "demo";
const SECRET_BYTES = 32;
const DEV_DATA_DIR = "./data";

type Setting = (name: string, developmentDefault: string) => string;

const store = globalThis as typeof globalThis & { cdRuntime?: Runtime };

/** Returns the process-wide service; route bundles are separate, so the instance lives on globalThis. */
export function getRuntime(): Runtime {
  return (store.cdRuntime ??= createRuntime());
}

function createRuntime(): Runtime {
  const isProduction = process.env.NODE_ENV === "production";
  const setting: Setting = (name, developmentDefault) => {
    const value = process.env[name];
    if (value) return value;
    if (isProduction) throw new Error(`${name} must be set by the supervisor`);
    return developmentDefault;
  };

  const profile = setting("CD_PROFILE", DEMO_PROFILE);
  const competition = loadConfig(profile);
  // The address is also a setting, because the policy that teams verify shows it.
  const portal = { ...competition.portal, url: setting("CD_PORTAL_URL", competition.portal.url) };
  if (isProduction && profile !== DEMO_PROFILE && portal.url !== competition.portal.url) {
    throw new Error("CD_PORTAL_URL is not the portal in the season's config");
  }
  const service = new SubmissionService({
    config: competition,
    portal: (credentials, signal) => fetchPortal(portal, credentials, { signal }),
    redactor: { redact: redactInWorker, edit: editInWorker },
    checker: (pdf, requirement) => checkInWorker(pdf, requirement, competition.clientNames ?? []),
    storage: createStorage(setting),
    ledger: createLedger(setting, profile),
    draftLog: (teamId) => createLedger(setting, profile, `draft-${teamId}`),
    master: isProduction
      ? receiveMasterSecret()
      : developmentSecret(setting("CD_DATA_DIR", DEV_DATA_DIR)),
  });
  return { competition, service };
}

function createStorage(setting: Setting): StorageBackend {
  const account = process.env.CD_STORAGE_ACCOUNT;
  const clientId = process.env.CD_IDENTITY_CLIENT_ID;
  if (account && clientId) return new AzureStorage(account, new ManagedIdentity(clientId));
  return new LocalStorage(setting("CD_DATA_DIR", DEV_DATA_DIR));
}

function createLedger(setting: Setting, profile: string, name?: string): LedgerStore {
  const vaultName = process.env.CD_VAULT_NAME;
  const clientId = process.env.CD_IDENTITY_CLIENT_ID;
  if (vaultName && clientId) {
    return new KeyVaultLedger(
      vaultName,
      new ManagedIdentity(clientId),
      profile === DEMO_PROFILE,
      name,
    );
  }
  return new LocalLedger(setting("CD_DATA_DIR", DEV_DATA_DIR), name);
}

/** Reads the secret once from the pipe the supervisor opened, so no child process can inherit it. */
function receiveMasterSecret(): Buffer {
  const descriptor = Number(process.env.CD_SECRET_FD);
  if (!descriptor) throw new Error("CD_SECRET_FD must be set by the supervisor");
  const secret = readFileSync(descriptor);
  closeSync(descriptor);
  if (secret.length !== SECRET_BYTES) throw new Error("The supervisor sent an invalid secret");
  return secret;
}

function developmentSecret(dataDir: string): Buffer {
  const file = path.join(dataDir, ".dev-secret");
  try {
    return Buffer.from(readFileSync(file, "utf8"), "hex");
  } catch {
    const secret = randomBytes(SECRET_BYTES);
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, secret.toString("hex"), { mode: 0o600 });
    return secret;
  }
}
