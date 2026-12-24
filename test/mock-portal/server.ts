import { randomUUID } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { makePdf } from "../support/documents.ts";

interface Account {
  password: string;
  teamName: string;
  score: string;
  /** A second team whose Globals feedback this account can see. */
  otherTeam?: string;
}

/** Several accounts share a team, as on the real portal, where every member can sign in. */
export const ACCOUNTS: Record<string, Account> = {
  "team-alpha": { password: "alpha123", teamName: "Team Alpha", score: "70.35" },
  "alpha-member": { password: "alpha456", teamName: "Team Alpha", score: "70.35" },
  "team-beta": { password: "beta123", teamName: "Team Beta", score: "66.67" },
  "team-gamma": { password: "gamma123", teamName: "Team Gamma", score: "62.50" },
  coach: {
    password: "coach123",
    teamName: "Team Alpha",
    score: "70.35",
    otherTeam: "Team Alpha B",
  },
  outsider: { password: "outsider123", teamName: "Team Omega", score: "12.00" },
};

export interface MockPortal {
  url: string;
  stop: () => Promise<void>;
}

/** Starts a stand-in for the CPTC scoring portal with a login form and per-round feedback PDFs. */
export async function startMockPortal(port = 4000, host = "127.0.0.1"): Promise<MockPortal> {
  const sessions = new Map<string, Account>();
  const server = http.createServer((req, res) => {
    handle(req, res, sessions).catch(() => res.writeHead(500).end());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(port, host, resolve);
  });
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    stop: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  sessions: Map<string, Account>,
): Promise<void> {
  const { pathname } = new URL(req.url ?? "/", "http://portal");
  if (pathname === "/login" && req.method === "POST") return signIn(req, res, sessions);
  if (pathname === "/login" || pathname === "/") return sendPage(res, 200, loginForm());

  const session = /(?:^|;\s*)portal=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
  const account = sessions.get(session ?? "");
  if (!account) return redirect(res, "/login");
  if (pathname === "/feedback") return sendPage(res, 200, feedbackPage(account));

  const round = /^\/feedback\/(regional|globals)\.pdf$/.exec(pathname)?.[1];
  if (!round) return sendPage(res, 404, "Not found");
  const pdf = await makePdf(`${account.teamName}: ${round} scoring feedback`, [
    `Overall score: ${account.score}`,
    "Strong findings, but the executive summary buries the business impact.",
    "Questions? Contact judge@cptc.example or 555-867-5309.",
  ]);
  res.writeHead(200, { "Content-Type": "application/pdf" }).end(pdf);
}

async function signIn(
  req: IncomingMessage,
  res: ServerResponse,
  sessions: Map<string, Account>,
): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
  const account = Object.hasOwn(ACCOUNTS, form.get("username") ?? "")
    ? ACCOUNTS[form.get("username")!]
    : undefined;
  if (!account || account.password !== form.get("password")) {
    return sendPage(res, 401, `<p>Invalid credentials</p>${loginForm()}`);
  }
  const id = randomUUID();
  sessions.set(id, account);
  redirect(res, "/feedback", { "Set-Cookie": `portal=${id}; Path=/; HttpOnly; SameSite=Lax` });
}

function redirect(res: ServerResponse, location: string, headers = {}): void {
  res.writeHead(303, { Location: location, ...headers }).end();
}

function sendPage(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(
    `<!doctype html><html lang="en"><title>Mock CPTC portal</title><body>${body}</body></html>`,
  );
}

function loginForm(): string {
  return `<h1>Mock CPTC portal</h1><form method="post" action="/login">
<p><label>Username <input name="username"></label></p>
<p><label>Password <input name="password" type="password"></label></p>
<button type="submit">Sign in</button></form>`;
}

function feedbackPage(account: Account): string {
  return `<h1 class="team-name">${account.teamName}</h1><ul>
<li><a class="download-feedback" href="/feedback/regional.pdf">Regional feedback</a></li>
<li><a class="download-feedback" href="/feedback/globals.pdf">Globals feedback</a></li>${
    account.otherTeam
      ? `<li><a class="download-feedback" href="/feedback/globals.pdf">${account.otherTeam}</a></li>`
      : ""
  }</ul>`;
}

if (import.meta.main) {
  const portal = await startMockPortal(
    Number(process.env.PORT ?? 4000),
    process.env.LISTEN_HOST ?? "127.0.0.1",
  );
  console.log(`Mock CPTC portal: ${portal.url}`);
  for (const [username, { password }] of Object.entries(ACCOUNTS)) {
    console.log(`  ${username} / ${password}`);
  }
}
