import http, { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface TwoStepPortal {
  url: string;
  stop: () => void;
}

/**
 * Starts a portal whose sign-in is on another site that asks for the name and the password on separate pages, like
 * Auth0. The portal itself fills in its pages with a script. The one account is "adam" with "secret"; "mfa" is asked
 * for a code after the right password.
 */
export async function startTwoStepPortal(teams: string[]): Promise<TwoStepPortal> {
  const portal = await listen((req, res) => {
    const { pathname, searchParams } = new URL(req.url!, "http://portal");
    const isSignedIn = req.headers.cookie?.includes("signed-in=yes");
    if (searchParams.has("code")) {
      res.setHeader("Set-Cookie", "signed-in=yes; Path=/");
      return send(res, "<p>Home</p>");
    }
    if (pathname === "/login" || !isSignedIn) {
      return send(res, `<script>location.href = "${identity.url}/identifier"</script>`);
    }
    const items = JSON.stringify(teams.map((team) => `<h3 class="team"> ${team} </h3>`).join(""));
    send(
      res,
      `<main></main><script>setTimeout(() => {
      document.querySelector("main").innerHTML = ${items};
    }, 300)</script>`,
    );
  });
  const identity = await listen(async (req, res) => {
    const form = new URLSearchParams(await read(req));
    const user = form.get("username") ?? "";
    if (!form.has("password")) {
      if (user) return send(res, passwordForm(user));
      return send(
        res,
        '<form method="post"><input type="password" hidden><input name="username"><button>Continue</button></form>',
      );
    }
    if (form.get("password") !== "secret") return send(res, `<p>Wrong</p>${passwordForm(user)}`);
    if (user === "mfa")
      return send(res, '<form><input name="code"><button>Continue</button></form>');
    res.writeHead(302, { Location: `${portal.url}/?code=1` }).end();
  });
  return {
    url: portal.url,
    stop: () => [portal, identity].forEach(({ server }) => server.close().closeAllConnections()),
  };
}

function passwordForm(user: string): string {
  return `<form method="post"><input type="hidden" name="username" value="${user}">
    <input type="password" name="password"><button>Continue</button></form>`;
}

async function listen(handle: (req: IncomingMessage, res: ServerResponse) => unknown) {
  const server: Server = http.createServer((req, res) => void handle(req, res));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function read(req: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of req) body += String(chunk);
  return body;
}

function send(res: ServerResponse, body: string): void {
  res.writeHead(200, { "Content-Type": "text/html" }).end(body);
}
