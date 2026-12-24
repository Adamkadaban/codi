import http from "node:http";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import tls, { type TLSSocket } from "node:tls";
import { X509Certificate } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { spkiSha256 } from "@/lib/attestation/snp";
import { Gateway } from "../../server/gateway";
import { IdleTimer } from "../../server/idle";
import { deriveTlsIdentity, selfSignedCertificate } from "../../server/tls";

const HOST = "cd.test";
const identity = deriveTlsIdentity(Buffer.alloc(32, 9), "tls/v1");

let app: http.Server;
let gateway: Gateway;
let idle: IdleTimer;
let forwarded: http.IncomingHttpHeaders;

const portOf = (server: http.Server | https.Server) => (server.address() as AddressInfo).port;

function get(path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string; spki: string }>((resolve, reject) => {
    https
      .get(
        {
          port: portOf(gateway.secure),
          path,
          headers: { host: HOST, ...headers },
          rejectUnauthorized: false,
          agent: false,
        },
        (response) => {
          const { raw } = (response.socket as TLSSocket).getPeerCertificate();
          let body = "";
          response.on("data", (chunk) => (body += chunk));
          response.on("end", () => {
            resolve({
              status: response.statusCode!,
              body,
              spki: spkiSha256(new X509Certificate(raw)),
            });
          });
        },
      )
      .on("error", reject);
  });
}

function openConnections(): Promise<number> {
  return new Promise((resolve, reject) => {
    gateway.secure.getConnections((error, count) => (error ? reject(error) : resolve(count)));
  });
}

function request(method: string, path: string) {
  return new Promise<number>((resolve, reject) => {
    https
      .request(
        {
          port: portOf(gateway.secure),
          path,
          method,
          headers: { host: HOST },
          rejectUnauthorized: false,
          agent: false,
        },
        (response) => {
          response.resume();
          resolve(response.statusCode!);
        },
      )
      .on("error", reject)
      .end();
  });
}

beforeEach(async () => {
  app = http.createServer((req, res) => {
    forwarded = req.headers;
    res.end("from the app");
  });
  await new Promise<void>((done) => app.listen(0, "127.0.0.1", done));
  idle = new IdleTimer(0, () => undefined);
  gateway = new Gateway(
    {
      publicHost: HOST,
      appPort: portOf(app),
      idle,
      attest: async (nonce) => ({ mode: "local", channel: null, genesis: null, nonce }) as never,
    },
    { key: identity.keyPem, cert: await selfSignedCertificate(HOST, identity) },
  );
  await gateway.listen(0, 0);
});

afterEach(() => {
  app.close();
  gateway.secure.close();
  gateway.plain.close();
});

describe("Gateway", () => {
  it("serves the app over TLS with the key named in attestation evidence", async () => {
    expect(await get("/")).toEqual({
      status: 200,
      body: "from the app",
      spki: identity.spkiSha256,
    });
  });

  it("refuses writes to pages, which only exploit scanners send", async () => {
    forwarded = {};
    expect(await request("POST", "/")).toBe(405);
    expect(await request("PUT", "/api/submission")).toBe(405);
    expect(forwarded).toEqual({});
  });

  it("requires a fresh nonce for attestation and passes it through", async () => {
    expect((await get("/api/attest")).status).toBe(400);
    expect((await get("/api/attest?nonce=short")).status).toBe(400);
    const nonce = "a".repeat(32);
    expect(JSON.parse((await get(`/api/attest?nonce=${nonce}`)).body).nonce).toBe(nonce);
  });

  it("only treats real visits as activity", async () => {
    const begin = vi.spyOn(idle, "begin");
    await get("/wp-login.php");
    await get("/", { host: "203.0.113.9" });
    await get("/healthz");
    await get("/api/status", { "sec-fetch-mode": "cors" });
    await get("/submit");
    expect(begin).not.toHaveBeenCalled();
    await get("/submit", { "sec-fetch-mode": "navigate" });
    expect(begin).toHaveBeenCalledOnce();
  });

  it("turns away uploads beyond what memory allows, then recovers", async () => {
    app.removeAllListeners("request");
    const waiting: http.ServerResponse[] = [];
    app.on("request", (_req, res) => waiting.push(res));
    const post = () => request("POST", "/api/submission");
    const accepted = Array.from({ length: 4 }, post);
    await vi.waitFor(() => expect(waiting).toHaveLength(4));
    expect(await post()).toBe(503);
    expect(await request("POST", "/api/submission/files/some-id")).toBe(503);
    app.removeAllListeners("request");
    app.on("request", (_req, res) => res.end());
    expect(await request("POST", "/api/session")).toBe(200);
    waiting.forEach((response) => response.end());
    expect(await Promise.all(accepted)).toEqual([200, 200, 200, 200]);
    app.removeAllListeners("request");
    app.on("request", (_req, res) => res.end());
    await vi.waitFor(async () => expect(await post()).toBe(200));
  });

  it.each([
    ["DELETE", "/api/submission"],
    ["POST", "/api/submission?x=1"],
    ["POST", "/api/%73ubmission"],
    ["POST", "/api/documents/some-id/edits"],
  ])("caps the body of anything that is not an upload: %s %s", async (method, path) => {
    const status = await new Promise<number>((resolve, reject) => {
      https
        .request(
          {
            port: portOf(gateway.secure),
            path,
            method,
            headers: { host: HOST, "content-length": String(1024 * 1024) },
            rejectUnauthorized: false,
            agent: false,
          },
          (response) => resolve(response.statusCode!),
        )
        .on("error", reject)
        .flushHeaders();
    });
    expect(status).toBe(413);
  });

  it("does not count a request that never finishes as a visit", async () => {
    const begin = vi.spyOn(idle, "begin");
    const unfinished = https.request({
      port: portOf(gateway.secure),
      path: "/api/submission",
      method: "POST",
      headers: { host: HOST, "sec-fetch-mode": "cors", "content-length": "1000" },
      rejectUnauthorized: false,
      agent: false,
    });
    unfinished.on("error", () => undefined);
    unfinished.write("a");
    await get("/healthz");
    expect(begin).not.toHaveBeenCalled();
    unfinished.destroy();
  });

  it("survives visitors who disconnect before the app answers", async () => {
    app.removeAllListeners("request");
    let answer: (() => void) | undefined;
    app.on("request", (_req, res) => (answer = () => res.end("late")));
    const abandoned = https.get({
      port: portOf(gateway.secure),
      headers: { host: HOST },
      rejectUnauthorized: false,
      agent: false,
    });
    abandoned.on("error", () => undefined);
    await vi.waitFor(() => expect(answer).toBeDefined());
    abandoned.destroy();
    await vi.waitFor(async () => expect(await openConnections()).toBe(0));
    answer!();
    await new Promise((done) => setTimeout(done, 50));

    app.removeAllListeners("request");
    app.on("request", (_req, res) => res.end("still here"));
    await vi.waitFor(async () => expect((await get("/")).body).toBe("still here"));
  });

  it.each(["//", "/%", "http://[", "/\u00ff"])("survives the malformed path %j", async (path) => {
    const send = (port: number, secure: boolean) =>
      new Promise<string>((resolve, reject) => {
        const socket = secure
          ? tls.connect({ port, rejectUnauthorized: false })
          : net.connect({ port });
        socket.on("error", reject);
        socket.on("data", (data) => {
          resolve(data.toString("latin1").split("\r\n")[0]);
          socket.destroy();
        });
        socket.write(`GET ${path} HTTP/1.1\r\nHost: ${HOST}\r\n\r\n`, "latin1");
      });
    expect(await send(portOf(gateway.secure), true)).toMatch(/^HTTP\/1\.1 [2-4]/);
    expect(await send(portOf(gateway.plain), false)).toMatch(/^HTTP\/1\.1 [2-4]/);
    expect((await get("/")).status).toBe(200);
  });

  it("answers certificate challenges and redirects everything else to HTTPS", async () => {
    gateway.set("token", "answer");
    const base = `http://127.0.0.1:${portOf(gateway.plain)}`;
    const challenge = await fetch(`${base}/.well-known/acme-challenge/token`);
    expect(await challenge.text()).toBe("answer");
    const redirect = await fetch(`${base}/submit`, { redirect: "manual" });
    expect(redirect.headers.get("location")).toBe(`https://${HOST}/submit`);
  });
});

describe("deriveTlsIdentity", () => {
  it("is stable for a secret and differs by purpose", () => {
    const again = deriveTlsIdentity(Buffer.alloc(32, 9), "tls/v1");
    expect(again.spkiSha256).toBe(identity.spkiSha256);
    expect(deriveTlsIdentity(Buffer.alloc(32, 9), "acme").spkiSha256).not.toBe(again.spkiSha256);
  });
});

describe("IdleTimer", () => {
  it("fires after the idle period, but never during a request", () => {
    vi.useFakeTimers();
    const onIdle = vi.fn();
    const timer = new IdleTimer(1, onIdle, 1000);
    const end = timer.begin();
    vi.advanceTimersByTime(10 * 60_000);
    expect(onIdle).not.toHaveBeenCalled();
    end();
    vi.advanceTimersByTime(59_000);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(onIdle).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});
