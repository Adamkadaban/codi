import { defineConfig, devices } from "@playwright/test";

const APP_PORT = 3100;
const PORTAL_PORT = 4100;
const DATA_DIR = `/tmp/cd-e2e-${process.pid}`;

/** Set E2E_BASE_URL to run the same tests against a deployed demo instance. */
const deployedUrl = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: "test/e2e",
  timeout: 300_000,
  globalTimeout: 10 * 60_000,
  workers: 1,
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: deployedUrl ?? `http://localhost:${APP_PORT}`,
    ignoreHTTPSErrors: Boolean(deployedUrl),
    trace: "retain-on-failure",
  },
  webServer: deployedUrl
    ? undefined
    : [
        {
          command: "node test/mock-portal/server.ts",
          env: { PORT: String(PORTAL_PORT) },
          port: PORTAL_PORT,
        },
        {
          command: `npx next dev --port ${APP_PORT}`,
          env: { CD_PORTAL_URL: `http://localhost:${PORTAL_PORT}`, CD_DATA_DIR: DATA_DIR },
          url: `http://localhost:${APP_PORT}/api/status`,
          timeout: 120_000,
        },
      ],
});
