const IMDS_TOKEN_URL =
  "http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01";
const REFRESH_MARGIN_MS = 5 * 60_000;
const ATTEMPTS = 6;

export interface AccessToken {
  token: string;
  expiresOnTimestamp: number;
}

/**
 * Fetches managed identity tokens the way Azure Container Instances serves them. `@azure/identity`
 * misdetects ACI as Service Fabric because ACI also sets IDENTITY_SERVER_THUMBPRINT.
 */
export class ManagedIdentity {
  private readonly cache = new Map<string, AccessToken>();

  private readonly clientId: string;

  constructor(clientId: string) {
    this.clientId = clientId;
  }

  async getToken(scopes: string | string[]): Promise<AccessToken> {
    const scope = Array.isArray(scopes) ? scopes[0] : scopes;
    const resource = scope.replace(/\/\.default$/, "");
    const cached = this.cache.get(resource);
    if (cached && cached.expiresOnTimestamp - Date.now() > REFRESH_MARGIN_MS) return cached;

    const token = await this.request(resource);
    this.cache.set(resource, token);
    return token;
  }

  private async request(resource: string): Promise<AccessToken> {
    const { IDENTITY_ENDPOINT, IDENTITY_HEADER } = process.env;
    const useAciEndpoint = Boolean(IDENTITY_ENDPOINT && IDENTITY_HEADER);
    const url = new URL(useAciEndpoint ? IDENTITY_ENDPOINT! : IMDS_TOKEN_URL);
    url.searchParams.set("resource", resource);
    url.searchParams.set("client_id", this.clientId);
    const headers: Record<string, string> = useAciEndpoint
      ? { secret: IDENTITY_HEADER! }
      : { Metadata: "true" };

    let lastError: unknown;
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      if (attempt > 0) await new Promise((done) => setTimeout(done, 1000 * 2 ** (attempt - 1)));
      try {
        const response = await fetch(url, {
          headers,
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error(`IMDS returned ${response.status}`);
        const body = (await response.json()) as { access_token: string; expires_on: string };
        return {
          token: body.access_token,
          expiresOnTimestamp: Number(body.expires_on) * 1000,
        };
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error("Managed identity token request failed", { cause: lastError });
  }
}
