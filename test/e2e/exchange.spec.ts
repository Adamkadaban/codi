import { expect, test, type Page } from "@playwright/test";

import { makePdf } from "../support/documents.ts";

/** Together the three files exceed the 10 MB that Next.js accepts by default. */
const ATTACHMENT_BYTES = 5 * 1024 * 1024;
const FILES = [
  "Regional report",
  "Regional feedback",
  "Globals report",
  "Globals presentation",
  "Globals feedback",
];

async function upload(page: Page, username: string, password: string): Promise<void> {
  const file = async (title: string) => ({
    name: "Jordan Rivera report.pdf",
    mimeType: "application/pdf",
    buffer: await makePdf(title, ["By Jordan Rivera, jordan@school.edu", "SQL injection"], {
      attachmentBytes: ATTACHMENT_BYTES,
    }),
  });
  await page.goto("/submit");
  await page.getByLabel("Regional report").setInputFiles(await file("Regional report"));
  await page.getByLabel("Globals report").setInputFiles(await file("Globals report"));
  await page.getByLabel("Globals presentation").setInputFiles(await file("Presentation"));
  await page.getByLabel("Names to redact").fill("Jordan Rivera");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Upload and redact" }).click();
}

async function lookThroughAll(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: /^Team .*'s draft$/ })).toBeVisible({
    timeout: 90_000,
  });
  await expect(page.getByRole("button", { name: "Submit documents" })).toBeDisabled();
  await page
    .getByRole("link", { name: /^Review / })
    .first()
    .click();
  const done = page.getByRole("button", { name: /^Mark .* reviewed$/ });
  for (const file of FILES) {
    await expect(page.getByRole("heading", { name: file, exact: true })).toBeVisible();
    await expect(page.getByAltText("Page 1")).toBeVisible();
    await done.click();
  }
}

async function submitForGood(page: Page): Promise<void> {
  await lookThroughAll(page);
  await page.getByRole("button", { name: "Submit documents" }).click();
  await page.getByRole("button", { name: "Confirm submission" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible({ timeout: 60_000 });
}

test("three teams exchange documents, then everything goes public", async ({ browser }) => {
  const newTeam = async () => (await browser.newContext()).newPage();
  const visitor = await newTeam();
  const cspErrors: string[] = [];
  visitor.on("console", (message) => {
    if (/Content Security Policy/.test(message.text())) cspErrors.push(message.text());
  });

  await visitor.goto("/");
  await expect(visitor.getByText("0 of 3 teams submitted")).toBeVisible();
  await visitor.goto("/library");
  await expect(visitor.getByRole("heading", { name: "Sign in" })).toBeVisible();

  const alpha = await newTeam();
  await upload(alpha, "team-alpha", "wrong");
  await expect(alpha.getByRole("alert").filter({ hasText: "rejected" })).toBeVisible({
    timeout: 60_000,
  });
  await alpha.getByLabel("Password").fill("alpha123");
  await alpha.getByRole("button", { name: "Upload and redact" }).click();
  await expect(alpha.getByRole("heading", { name: "Team Alpha's draft" })).toBeVisible({
    timeout: 90_000,
  });
  await expect(alpha.getByRole("link", { name: "Library" })).toHaveCount(0);
  const accessKey = await alpha.locator(".access-key").innerText();

  await alpha.getByRole("link", { name: "Review Regional report" }).click();
  await expect(alpha.getByAltText("Page 1")).toBeVisible();
  await alpha.getByLabel("Redact term across document").fill("injection");
  await alpha.getByRole("button", { name: "Add" }).click();
  await expect(alpha.getByText("injection, 1 place")).toBeVisible();
  const sheet = (await alpha.getByAltText("Page 1").boundingBox())!;
  await alpha.mouse.move(sheet.x + sheet.width * 0.05, sheet.y + sheet.height * 0.3);
  await alpha.mouse.down();
  await alpha.mouse.move(sheet.x + sheet.width * 0.5, sheet.y + sheet.height * 0.35, { steps: 4 });
  await alpha.mouse.up();
  await expect(alpha.getByText("Area, page 1")).toBeVisible();
  await alpha.getByRole("button", { name: "Mark an area" }).press("Enter");
  const handle = alpha.getByRole("button", { name: /^Area on page 1/ }).last();
  const start = (await handle.boundingBox())!;
  await handle.press("ArrowDown");
  await expect.poll(async () => (await handle.boundingBox())!.y).toBeGreaterThan(start.y);
  await handle.press("Delete");
  await alpha.getByRole("button", { name: "Redact 2 places" }).click();
  await expect(alpha.getByText("Redacted 2 places.")).toBeVisible({
    timeout: 60_000,
  });
  await alpha.getByRole("button", { name: /^Mark .* reviewed$/ }).click();
  await expect(alpha.getByRole("heading", { name: "Regional feedback" })).toBeVisible();

  await alpha.goto("/review");
  await expect(alpha.getByRole("row", { name: /Regional report/ })).toContainText("Reviewed.");
  await expect(alpha.getByText("4 documents left to review")).toBeVisible();
  await alpha.getByLabel(/Replace PDF for regional report/).setInputFiles({
    name: "better.pdf",
    mimeType: "application/pdf",
    buffer: await makePdf("Better report", ["By Jordan Rivera"]),
  });
  await expect(alpha.getByText("5 documents left to review")).toBeVisible({ timeout: 90_000 });

  await alpha.getByRole("button", { name: "Discard draft" }).click();
  await alpha.getByRole("button", { name: "Cancel" }).click();
  await submitForGood(alpha);
  await expect(alpha.getByText("Submission recorded.")).toBeVisible();
  await expect(alpha.getByRole("row", { name: /Team Alpha/ })).toContainText("Your team");

  const beta = await newTeam();
  await upload(beta, "team-beta", "beta123");
  await submitForGood(beta);
  const link = beta.getByRole("link", { name: "View Team Alpha Globals report" });
  const shared = await beta.request.get((await link.getAttribute("href"))!);
  expect(shared.headers()["content-type"]).toBe("application/pdf");
  expect((await visitor.request.get((await link.getAttribute("href"))!)).status()).toBe(403);

  const teammate = await newTeam();
  await teammate.goto("/library");
  await teammate.getByLabel("Team key").fill(accessKey);
  await teammate.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(teammate.getByRole("row", { name: /Team Beta/ })).toBeVisible();

  const gamma = await newTeam();
  await upload(gamma, "team-gamma", "gamma123");
  await expect(gamma.getByText(/You are the last remaining team/)).toBeVisible({ timeout: 90_000 });
  await submitForGood(gamma);

  await visitor.goto("/library");
  await expect(
    visitor.getByText("All rostered teams have submitted. All documents are publicly accessible."),
  ).toBeVisible();
  await expect(visitor.getByRole("row", { name: /Team Gamma/ })).toBeVisible();
  expect(cspErrors).toEqual([]);
});
