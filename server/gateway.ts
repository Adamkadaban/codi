import http, { type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import { pipeline } from "node:stream";

import type { AttestationResponse } from "../src/lib/attestation/evidence.ts";
import type { IdleTimer } from "./idle.ts";
import type { ChallengeResponder } from "./tls.ts";

const MAX_BODY_BYTES = 130 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15 * 60_000;
/** Each upload is buffered in memory, and the hardware rate-limits attestation. */
const MAX_CONCURRENT_UPLOADS = 4;
const MAX_CONCURRENT_ATTESTATIONS = 8;
const STALLED_UPLOAD_MS = 20_000;
/** Every other POST is treated as an upload, so an odd spelling of the path cannot avoid the limits. */
const UPLOADS = /^\/api\/submission(?:\/files\/[\w-]+)?$/;
/** Enough for several hundred areas to black out. */
const MAX_SMALL_BODY_BYTES = 64 * 1024;
const NONCE = /^[A-Za-z0-9_-]{16,128}$/;
const PAGE_METHODS = ["GET", "HEAD"];
const API_METHODS = [...PAGE_METHODS, "POST", "DELETE"];
const ACME_PREFIX = "/.well-known/acme-challenge/";
const ACTIVITY_PATHS = /^\/(?:$|submit|review|library|verify|api\/(?!status))/;

export interface GatewayOptions {
  publicHost: string;
  appPort: number;
  idle: IdleTimer;
  attest: (nonce: string) => Promise<AttestationResponse>;
}

/** Terminates TLS inside the TEE and forwards to the app on loopback. */
export class Gateway implements ChallengeResponder {
  readonly secure: https.Server;
  readonly plain: http.Server;
  private readonly options: GatewayOptions;
  private readonly challenges = new Map<string, string>();
  private uploads = 0;
  private attestations = 0;

  constructor(options: GatewayOptions, credentials: { key: string; cert: string }) {
    this.options = options;
    this.secure = https.createServer({ ...credentials, minVersion: "TLSv1.2" }, (req, res) => {
      this.handleSecure(req, res).catch(() => rejectRequest(res));
    });
    this.secure.requestTimeout = REQUEST_TIMEOUT_MS;
    this.plain = http.createServer((req, res) => {
      try {
        this.handlePlain(req, res);
      } catch {
        rejectRequest(res);
      }
    });
  }

  async listen(httpsPort: number, httpPort: number): Promise<void> {
    await Promise.all([listen(this.secure, httpsPort), listen(this.plain, httpPort)]);
  }

  useCertificate(credentials: { key: string; cert: string }): void {
    this.secure.setSecureContext({ ...credentials, minVersion: "TLSv1.2" });
  }

  set(token: string, response: string): void {
    this.challenges.set(token, response);
  }

  clear(token: string): void {
    this.challenges.delete(token);
  }

  private handlePlain(req: IncomingMessage, res: ServerResponse): void {
    const url = req.url ?? "/";
    if (url.startsWith(ACME_PREFIX)) {
      const response = this.challenges.get(url.slice(ACME_PREFIX.length));
      res.writeHead(response ? 200 : 404, { "Content-Type": "text/plain" }).end(response ?? "");
      return;
    }
    res.writeHead(308, { Location: `https://${this.options.publicHost}${url}` }).end();
  }

  private async handleSecure(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `https://${this.options.publicHost}`);
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
    if (url.pathname === "/healthz") {
      res.writeHead(200, { "Access-Control-Allow-Origin": "*" }).end("ok");
      return;
    }
    if (hostname(req) !== this.options.publicHost) {
      res.writeHead(421).end("Unknown host");
      return;
    }

    const methods = url.pathname.startsWith("/api/") ? API_METHODS : PAGE_METHODS;
    if (!methods.includes(req.method ?? "")) {
      res.writeHead(405, { Allow: methods.join(", ") }).end();
      return;
    }

    if (isVisitor(req, url)) this.trackVisit(req, res);
    if (url.pathname === "/api/attest") await this.serveAttestation(url, res);
    else this.forward(req, res);
  }

  /** Waits for the whole request, so holding a connection open does not count as using the site. */
  private trackVisit(req: IncomingMessage, res: ServerResponse): void {
    req.once("end", () => {
      if (!res.destroyed) res.once("close", this.options.idle.begin());
    });
  }

  private async serveAttestation(url: URL, res: ServerResponse): Promise<void> {
    const nonce = url.searchParams.get("nonce") ?? "";
    if (!NONCE.test(nonce)) {
      sendJson(res, 400, { error: "Pass a nonce of 16 to 128 URL-safe characters." });
      return;
    }
    if (this.attestations >= MAX_CONCURRENT_ATTESTATIONS) {
      sendJson(res, 503, { error: "Too many checks at once. Try again in a moment." });
      return;
    }
    this.attestations += 1;
    try {
      sendJson(res, 200, await this.options.attest(nonce));
    } catch (error) {
      console.error("Attestation failed:", error instanceof Error ? error.message : "unknown");
      sendJson(res, 503, { error: "The hardware did not return an attestation report." });
    } finally {
      this.attestations -= 1;
    }
  }

  private forward(req: IncomingMessage, res: ServerResponse): void {
    const isUpload = req.method === "POST" && UPLOADS.test(req.url ?? "");
    const maxBytes = isUpload ? MAX_BODY_BYTES : MAX_SMALL_BODY_BYTES;
    if (Number(req.headers["content-length"] ?? 0) > maxBytes) {
      sendJson(res, 413, { error: "That upload is too large." });
      return;
    }
    if (isUpload) {
      if (this.uploads >= MAX_CONCURRENT_UPLOADS) {
        sendJson(res, 503, { error: "Several teams are uploading right now. Try again shortly." });
        return;
      }
      this.uploads += 1;
      res.once("close", () => (this.uploads -= 1));
      dropIfStalled(req);
    }
    const headers = {
      ...req.headers,
      "x-forwarded-proto": "https",
      "x-forwarded-host": this.options.publicHost,
    };
    const upstream = http.request(
      { host: "127.0.0.1", port: this.options.appPort, method: req.method, path: req.url, headers },
      (response) => {
        // The visitor may have left while the app was working; piping to a closed response throws.
        if (res.destroyed) {
          response.destroy();
          return;
        }
        res.writeHead(response.statusCode ?? 502, response.headers);
        pipeline(response, res, () => undefined);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) sendJson(res, 502, { error: "The app is not responding." });
      else res.destroy();
    });

    res.once("close", () => upstream.destroy());

    let received = 0;
    req.on("data", (chunk: Buffer) => {
      received += chunk.length;
      if (received <= maxBytes) return;
      upstream.destroy();
      req.destroy();
    });
    pipeline(req, upstream, () => undefined);
  }
}

/** Frees an upload slot whose sender has stopped sending. */
function dropIfStalled(req: IncomingMessage): void {
  const timer = setTimeout(() => req.destroy(), STALLED_UPLOAD_MS);
  req.on("data", () => timer.refresh());
  req.once("end", () => clearTimeout(timer));
  req.once("close", () => clearTimeout(timer));
}

/**
 * Decides whether somebody is really using the site. New certificates are public, so scanners arrive within
 * minutes; they must not keep the meter running. Browsers always send Sec-Fetch-Mode and scanners rarely do.
 */
function isVisitor(req: IncomingMessage, url: URL): boolean {
  return ACTIVITY_PATHS.test(url.pathname) && req.headers["sec-fetch-mode"] !== undefined;
}

/** One malformed or abandoned request must never take the server down with it. */
function rejectRequest(res: ServerResponse): void {
  if (res.headersSent) res.destroy();
  else sendJson(res, 400, { error: "That request could not be understood." });
}

function hostname(req: IncomingMessage): string {
  return (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function listen(server: http.Server | https.Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
}
