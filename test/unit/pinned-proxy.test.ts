import type http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { deriveTlsIdentity, selfSignedCertificate } from "../../server/tls";
import { startPinnedProxy } from "../../tools/pinned-proxy";

const verified = deriveTlsIdentity(Buffer.alloc(32, 1), "tls/v1");
const impostor = deriveTlsIdentity(Buffer.alloc(32, 2), "tls/v1");
const servers: { close: () => void }[] = [];

async function startSite(identity: typeof verified, handler: http.RequestListener) {
  const site = https.createServer(
    { key: identity.keyPem, cert: await selfSignedCertificate("localhost", identity) },
    handler,
  );
  await new Promise<void>((done) => site.listen(0, done));
  servers.push(site);
  return new URL(`https://localhost:${(site.address() as AddressInfo).port}`);
}

afterEach(() => servers.splice(0).forEach((server) => server.close()));

describe("startPinnedProxy", () => {
  const localCookie = `cd-access-${verified.spkiSha256.slice(0, 16)}`;

  it("forwards only this deployment's session cookie to the verified server", async () => {
    let received: string | undefined;
    const origin = await startSite(verified, (req, res) => {
      received = req.headers.cookie;
      res.setHeader("Set-Cookie", "__Host-cd-access=key; Path=/; Secure; HttpOnly");
      res.end("site");
    });
    const { url, server } = await startPinnedProxy(origin, verified.spkiSha256);
    servers.push(server);
    const response = await fetch(url, {
      headers: { cookie: `cd-access-0123456789abcdef=other; ${localCookie}=key; theme=dark` },
    });
    expect(await response.text()).toBe("site");
    expect(response.headers.get("set-cookie")).toBe(`${localCookie}=key; Path=/; HttpOnly`);
    expect(received).toBe("__Host-cd-access=key");
  });

  it("survives a malformed request", async () => {
    const origin = await startSite(verified, (_req, res) => res.end("ok"));
    const { url, server } = await startPinnedProxy(origin, verified.spkiSha256);
    servers.push(server);
    await fetch(`${url}//`);
    expect(await (await fetch(url)).text()).toBe("ok");
  });

  it("sends nothing to a server with another key", async () => {
    let reached = false;
    const origin = await startSite(impostor, (_req, res) => {
      reached = true;
      res.end();
    });
    const { url, server } = await startPinnedProxy(origin, verified.spkiSha256);
    servers.push(server);
    const response = await fetch(url, { method: "POST", body: "portal password" });
    expect(response.status).toBe(502);
    expect(await response.text()).toContain("key changed");
    expect(reached).toBe(false);
  });
});
