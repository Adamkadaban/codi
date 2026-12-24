import { afterEach, describe, expect, it, vi } from "vitest";

import { mkdtempSync, openSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** The variables the supervisor passes on in a confidential container; there is no data directory there. */
function useTeeEnvironment(): void {
  const secret = path.join(mkdtempSync(path.join(tmpdir(), "cd-runtime-")), "secret");
  writeFileSync(secret, Buffer.alloc(32, 1));
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("CD_PROFILE", "demo");
  vi.stubEnv("CD_PORTAL_URL", "https://portal.example");
  vi.stubEnv("CD_STORAGE_ACCOUNT", "cdstorage");
  vi.stubEnv("CD_VAULT_NAME", "cd-vault");
  vi.stubEnv("CD_IDENTITY_CLIENT_ID", "11111111-2222-3333-4444-555555555555");
  vi.stubEnv("CD_SECRET_FD", String(openSync(secret, "r")));
}

describe("getRuntime", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    delete (globalThis as { cdRuntime?: unknown }).cdRuntime;
  });

  it("starts with exactly what the supervisor provides in a TEE", async () => {
    useTeeEnvironment();
    const { getRuntime } = await import("@/lib/http/runtime");
    expect(getRuntime().competition.teams).toHaveLength(3);
  });

  it("refuses to start in production without a secret from the supervisor", async () => {
    useTeeEnvironment();
    vi.stubEnv("CD_SECRET_FD", undefined);
    const { getRuntime } = await import("@/lib/http/runtime");
    expect(() => getRuntime()).toThrow("CD_SECRET_FD");
  });

  it("refuses a portal other than the one in the season's config", async () => {
    useTeeEnvironment();
    vi.stubEnv("CD_PROFILE", "season");
    vi.doMock("@/lib/config", async (original) => {
      const actual = await original<typeof import("@/lib/config")>();
      return { ...actual, loadConfig: () => actual.loadConfig("demo") };
    });
    const { getRuntime } = await import("@/lib/http/runtime");
    expect(() => getRuntime()).toThrow("CD_PORTAL_URL is not the portal");
    vi.doUnmock("@/lib/config");
  });
});
