import { X509Certificate } from "node:crypto";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { pipeline, type Duplex } from "node:stream";
import tls from "node:tls";

import { spkiSha256 } from "../src/lib/attestation/snp.ts";

const SECURE_COOKIE = "__Host-cd-access";

/** Opens TLS connections only to the server holding the attested key, whatever DNS or certificates say. */
export class PinnedAgent extends https.Agent {
  private readonly expectedSpki: string;

  constructor(expectedSpki: string) {
    super({ keepAlive: true });
    this.expectedSpki = expectedSpki;
  }

  override createConnection(
    options: https.RequestOptions,
    callback?: (error: Error | null, stream: Duplex) => void,
  ): undefined {
    const connection = { ...options, rejectUnauthorized: false } as tls.ConnectionOptions;
    const socket = tls.connect(connection, () => {
      const { raw } = socket.getPeerCertificate();
      if (raw && spkiSha256(new X509Certificate(raw)) === this.expectedSpki)
        callback?.(null, socket);
      else socket.destroy(new Error("The server's key changed since it was verified"));
    });
    socket.once("error", (error) => callback?.(error, socket));
    return undefined;
  }
}

/**
 * Serves the site on localhost over the pinned connection. The session cookie is renamed because browsers only
 * accept the `__Host-` prefix over HTTPS. Its local name includes the key, since localhost cookies are shared
 * between ports and one deployment must never receive another's.
 */
export async function startPinnedProxy(
  origin: URL,
  expectedSpki: string,
  port = 0,
): Promise<{ url: string; server: http.Server }> {
  const agent = new PinnedAgent(expectedSpki);
  const localCookie = `cd-access-${expectedSpki.slice(0, 16)}`;
  const server = http.createServer((req, res) => {
    const localHost = `localhost:${(server.address() as AddressInfo).port}`;
    if (req.headers.host !== localHost) {
      res.writeHead(421).end();
      return;
    }
    const headers = { ...req.headers, host: origin.host };
    delete headers.cookie;
    const session = new RegExp(`(?:^|;\\s*)${localCookie}=([^;]*)`).exec(req.headers.cookie ?? "");
    if (session) headers.cookie = `${SECURE_COOKIE}=${session[1]}`;
    const upstream = https.request(
      {
        hostname: origin.hostname,
        port: origin.port || 443,
        path: req.url,
        method: req.method,
        headers,
        agent,
      },
      (response) => {
        const cookies = response.headers["set-cookie"]?.map((cookie) =>
          cookie.replace(SECURE_COOKIE, localCookie).replace(/;\s*Secure/i, ""),
        );
        const rest = { ...response.headers };
        delete rest["strict-transport-security"];
        if (res.destroyed) {
          response.destroy();
          return;
        }
        res.writeHead(response.statusCode ?? 502, {
          ...rest,
          ...(cookies && { "set-cookie": cookies }),
        });
        pipeline(response, res, () => undefined);
      },
    );
    upstream.on("error", (error) => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502, { "Content-Type": "text/plain" }).end(`Blocked: ${error.message}`);
    });
    res.once("close", () => upstream.destroy());
    pipeline(req, upstream, () => undefined);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(port, "127.0.0.1", resolve);
  });
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, server };
}
