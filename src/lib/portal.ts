import { chromium, type BrowserContext, type Locator, type Page } from "playwright-core";

import { PortalAuthError, PortalScrapeError, isUserFacing } from "./errors.ts";
import { endProcessesOf, newUser } from "./separate-user.ts";
import type {
  CompetitionStage,
  PortalConfig,
  PortalCredentials,
  PortalFeedback,
  PortalResult,
} from "./types.ts";

const TIMEOUT_MS = 30_000;
const SIGN_IN_MS = 20_000;
const SETTLE_MS = 10_000;
const POLL_MS = 200;
const MAX_FEEDBACK_BYTES = 40 * 1024 * 1024;
const PDF_MAGIC = "%PDF";

export interface PortalOptions {
  /** Sees the page that something went wrong on, for finding out why. */
  onFailure?: (page: Page) => Promise<void>;
  signal?: AbortSignal;
}

/** Signs in to the CPTC portal, reads which teams the account belongs to, and downloads their feedback. */
export async function fetchPortal(
  config: PortalConfig,
  credentials: PortalCredentials,
  { onFailure = async () => undefined, signal }: PortalOptions = {},
): Promise<PortalResult> {
  signal?.throwIfAborted();
  const uid = newUser();
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    // Not ours, which holds the credentials for the storage.
    env: { PATH: process.env.PATH ?? "", ...(uid && { BROWSER_UID: String(uid) }) },
    timeout: TIMEOUT_MS,
  });
  const leave = () => void browser.close();
  signal?.addEventListener("abort", leave, { once: true });
  try {
    signal?.throwIfAborted(); // the visitor may have left while the browser started
    const context = await browser.newContext();
    context.setDefaultTimeout(TIMEOUT_MS);
    const page = await context.newPage();
    try {
      await signIn(page, config, credentials);
      await visit(page, config.url + config.teamPath);
      const teamNames = await readTeamNames(page, config);
      return { teamNames, feedback: await downloadFeedback(page, context, config) };
    } catch (error) {
      if (!signal?.aborted) await onFailure(page);
      throw error;
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (isUserFacing(error)) throw error;
    throw new PortalScrapeError("The CPTC portal did not respond as expected. Try again shortly.");
  } finally {
    signal?.removeEventListener("abort", leave);
    await browser.close();
    if (uid) await endProcessesOf(uid);
  }
}

/** Fills in the sign-in form, which may be on another site and may ask for the password on a second page. */
async function signIn(
  page: Page,
  { url, loginPath, selectors }: PortalConfig,
  { username, password }: PortalCredentials,
): Promise<void> {
  const visible = (selector: string) => page.locator(selector).filter({ visible: true }).first();
  const passwordInput = visible(selectors.passwordInput);
  const loginButton = visible(selectors.loginButton);

  await visit(page, url + loginPath);
  await visible(selectors.usernameInput).fill(username);
  if (!(await passwordInput.isVisible())) await loginButton.click();
  await passwordInput.fill(password);
  await loginButton.click();

  const { origin } = new URL(url);
  const deadline = Date.now() + SIGN_IN_MS;
  while (Date.now() < deadline) {
    const current = new URL(page.url());
    if (current.origin === origin && current.pathname !== loginPath) {
      await settle(page); // leaving earlier could interrupt the last step of the sign-in
      return;
    }
    if (await isEmpty(passwordInput)) {
      throw new PortalAuthError("The CPTC portal rejected that username or password.");
    }
    await page.waitForTimeout(POLL_MS);
  }
  throw new PortalScrapeError(
    "The CPTC portal did not finish the sign-in. Accounts with a second factor or a CAPTCHA are not supported.",
  );
}

/** A password field is only empty again when the portal shows a new form after a wrong password. */
async function isEmpty(input: Locator): Promise<boolean> {
  if (!(await input.isVisible())) return false;
  const value = await input.inputValue({ timeout: POLL_MS }).catch(() => null);
  return value === "";
}

async function visit(page: Page, url: string): Promise<void> {
  try {
    await page.goto(url);
  } catch {
    throw new PortalScrapeError("The CPTC portal could not be reached. Try again shortly.");
  }
  await settle(page);
}

/** Waits for content that a page loads later. Some pages never stop loading, so this gives up quietly. */
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: SETTLE_MS }).catch(() => undefined);
}

async function readTeamNames(page: Page, { selectors }: PortalConfig): Promise<string[]> {
  const elements = page.locator(selectors.teamName);
  await elements
    .first()
    .waitFor({ timeout: SETTLE_MS })
    .catch(() => undefined);
  const names = (await elements.allTextContents()).map((name) => name.trim()).filter(Boolean);
  if (names.length === 0) {
    throw new PortalScrapeError("The CPTC portal did not show a team name.");
  }
  return [...new Set(names)];
}

async function downloadFeedback(
  page: Page,
  context: BrowserContext,
  { url: portalUrl, teamPath, feedbackPath, selectors }: PortalConfig,
): Promise<PortalFeedback[]> {
  if (!feedbackPath || !selectors.feedbackLink) return [];
  if (feedbackPath !== teamPath) await visit(page, portalUrl + feedbackPath);
  const { origin } = new URL(portalUrl);
  const feedback = new Map<CompetitionStage, Buffer>();
  for (const link of await page.locator(selectors.feedbackLink).all()) {
    const url = new URL((await link.getAttribute("href")) ?? "", page.url());
    if (url.origin !== origin) {
      throw new PortalScrapeError("The CPTC portal linked to feedback on another site.");
    }
    const label = (await link.textContent()) ?? "";
    const stage = /regional/i.test(label) ? "regional" : "globals";
    if (feedback.has(stage)) {
      throw new PortalScrapeError(
        `The CPTC portal shows more than one ${stage} feedback for this account, so it is unclear which is your team's.`,
      );
    }
    feedback.set(stage, await download(context, url));
  }
  return [...feedback].map(([stage, data]) => ({ stage, data }));
}

async function download(context: BrowserContext, url: URL): Promise<Buffer> {
  const response = await context.request.get(url.href, { maxRedirects: 0 });
  if (!response.ok()) throw new PortalScrapeError("Scoring feedback could not be downloaded.");
  const data = await response.body();
  if (data.length > MAX_FEEDBACK_BYTES || data.subarray(0, 4).toString("latin1") !== PDF_MAGIC) {
    throw new PortalScrapeError("Scoring feedback was not a PDF.");
  }
  return data;
}
