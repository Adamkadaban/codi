import { LedgerUnavailableError } from "../errors.ts";
import type { ManagedIdentity } from "../storage/managed-identity.ts";
import type { LedgerRecord, LedgerStore } from "./store.ts";

const API_VERSION = "7.4";
const SCOPE = "https://vault.azure.net/.default";
const TIMEOUT_MS = 15_000;
const PAGE_SIZE = 25; // the most that Key Vault allows
const MAX_PAGES = 200;
/** With a shorter period the operator could delete the ledger, wait, and start a new one within a season. */
const MINIMUM_RETENTION_DAYS = 90;

interface SecretVersion {
  id: string;
  value?: string;
  attributes: { enabled: boolean; recoveryLevel: string; recoverableDays?: number };
}

/**
 * Keeps the ledger as versions of one Key Vault secret. Versions cannot be edited or removed one by one, and
 * purge protection means that the secret cannot be erased or replaced either, not even by the vault's owner.
 */
export class KeyVaultLedger implements LedgerStore {
  private readonly host: string;
  private readonly identity: ManagedIdentity;
  private readonly allowErasable: boolean;
  private readonly secret: string;
  private readonly known = new Map<string, LedgerRecord>();

  /** `allowErasable` accepts a vault without purge protection, for demos that must be fully deletable. */
  constructor(
    vaultName: string,
    identity: ManagedIdentity,
    allowErasable: boolean,
    secret = "submission-ledger",
  ) {
    this.host = `https://${vaultName}.vault.azure.net`;
    this.identity = identity;
    this.allowErasable = allowErasable;
    this.secret = secret;
  }

  async read(): Promise<LedgerRecord[]> {
    const records: LedgerRecord[] = [];
    const versions = await this.listVersions();
    versions.forEach((version) => this.requirePermanent(version));
    for (let start = 0; start < versions.length; start += PAGE_SIZE) {
      const page = versions.slice(start, start + PAGE_SIZE);
      records.push(...(await Promise.all(page.map((version) => this.resolve(version)))));
    }
    return records;
  }

  async append(value: string): Promise<LedgerRecord> {
    const version = await this.request<SecretVersion>("PUT", `/secrets/${this.secret}`, { value });
    this.requirePermanent(version);
    const record = { id: version.id, enabled: true, value };
    this.known.set(version.id, record);
    return record;
  }

  private async listVersions(): Promise<SecretVersion[]> {
    const versions: SecretVersion[] = [];
    let path: string | null = `/secrets/${this.secret}/versions`;
    for (let page = 0; path; page++) {
      if (page === MAX_PAGES) throw new Error("The submission ledger has too many records");
      const body: { value: SecretVersion[]; nextLink: string | null } = await this.request(
        "GET",
        path,
      );
      versions.push(...body.value);
      path = body.nextLink ? this.pathWithinVault(body.nextLink) : null;
    }
    return versions;
  }

  /** Values never change, so each is fetched once. */
  private async resolve({ id, attributes }: SecretVersion): Promise<LedgerRecord> {
    if (!attributes.enabled) return { id, enabled: false, value: null };
    const known = this.known.get(id);
    if (known) return known;
    const { value } = await this.request<SecretVersion>("GET", this.pathWithinVault(id));
    const record = { id, enabled: true, value: value ?? null };
    this.known.set(id, record);
    return record;
  }

  private requirePermanent({ attributes }: SecretVersion): void {
    if (this.allowErasable) return;
    const isErasable = attributes.recoveryLevel.includes("Purgeable");
    if (isErasable || (attributes.recoverableDays ?? 0) < MINIMUM_RETENTION_DAYS) {
      throw new Error("The vault does not protect the submission ledger from being erased");
    }
  }

  private pathWithinVault(url: string): string {
    const { origin, pathname, search } = new URL(url);
    if (origin !== this.host) throw new Error("Key Vault pointed to another host");
    return pathname + search;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    try {
      return await this.send<T>(method, path, body);
    } catch (error) {
      console.error("Submission ledger:", error instanceof Error ? error.message : "unknown");
      throw new LedgerUnavailableError();
    }
  }

  private async send<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = new URL(path, this.host);
    url.searchParams.set("api-version", API_VERSION);
    const { token } = await this.identity.getToken(SCOPE);
    const response = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 404 && method === "GET") return { value: [], nextLink: null } as T;
    if (!response.ok) throw new Error(`${method} failed (${response.status})`);
    return (await response.json()) as T;
  }
}
