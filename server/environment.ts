export type Environment = TeeEnvironment | LocalEnvironment;

interface CommonEnvironment {
  deployment: string;
  publicHost: string;
  profile: string;
  portalUrl: string;
  idleMinutes: number;
}

export interface TeeEnvironment extends CommonEnvironment {
  mode: "tee";
  storageAccount: string;
  vaultName: string;
  identityClientId: string;
  maaHost: string;
  acmeDirectory: string;
}

export interface LocalEnvironment extends CommonEnvironment {
  mode: "local";
  dataDir: string;
}

const DEMO_PROFILE = "demo";
/** Microsoft's shared attestation instances; a custom instance could be configured by the operator to lie. */
const SHARED_MAA_HOST = /^shared[a-z0-9]+\.[a-z0-9]+\.attest\.azure\.net$/;
const ACME_DIRECTORY = /^https:\/\/acme-(staging-)?v02\.api\.letsencrypt\.org\/directory$/;

/**
 * Reads the measured configuration. The host may drop environment variables without changing the
 * attested policy, so every variable is mandatory and nothing falls back to a default.
 */
export function readEnvironment(source: NodeJS.ProcessEnv): Environment {
  const need = (name: string, pattern: RegExp): string => {
    const value = source[name];
    if (!value || !pattern.test(value)) throw new Error(`${name} is missing or invalid`);
    return value;
  };

  const common = {
    deployment: need("CD_DEPLOYMENT", /^[a-z0-9-]+$/),
    publicHost: need("CD_PUBLIC_HOST", /^[a-z0-9.-]+$/),
    profile: need("CD_PROFILE", /^[a-z0-9-]+$/),
    portalUrl: need("CD_PORTAL_URL", /^https?:\/\/[^\s]+$/),
    idleMinutes: Number(need("CD_IDLE_MINUTES", /^\d{1,5}$/)),
  };
  if (common.profile !== DEMO_PROFILE && !common.portalUrl.startsWith("https://")) {
    throw new Error("CD_PORTAL_URL must use HTTPS outside the demo");
  }
  if (need("CD_MODE", /^(tee|local)$/) === "local") {
    return { ...common, mode: "local", dataDir: need("CD_DATA_DIR", /^\//) };
  }
  return {
    ...common,
    mode: "tee",
    maaHost: need("CD_MAA_HOST", SHARED_MAA_HOST),
    acmeDirectory: need("CD_ACME_DIRECTORY", ACME_DIRECTORY),
    storageAccount: need("CD_STORAGE_ACCOUNT", /^[a-z0-9]{3,24}$/),
    vaultName: need("CD_VAULT_NAME", /^[a-zA-Z0-9-]{3,24}$/),
    identityClientId: need("CD_IDENTITY_CLIENT_ID", /^[0-9a-f-]{36}$/),
  };
}
