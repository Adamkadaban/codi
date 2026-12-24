import { execFile } from "node:child_process";
import https from "node:https";
import type { AddressInfo } from "node:net";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { deriveTlsIdentity, selfSignedCertificate } from "../../server/tls";

let server: https.Server | null = null;
afterEach(() => void server?.close());

/** Runs the real script against a server that answers with `body`. */
async function verify(body: string): Promise<{ code: number; output: string }> {
  const identity = deriveTlsIdentity(Buffer.alloc(32, 1), "tls/v1");
  const cert = await selfSignedCertificate("localhost", identity);
  server = https.createServer({ key: identity.keyPem, cert }, (_req, res) => res.end(body));
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const script = path.join(import.meta.dirname, "../../tools/verify.ts");
  return new Promise((done) => {
    execFile(process.execPath, [script, `https://localhost:${port}`], (error, stdout, stderr) =>
      done({ code: Number(error?.code ?? 0), output: stdout + stderr }),
    );
  });
}

describe("verify.ts", () => {
  it.each([
    ["something that isn't JSON", "\u001b[2J\u001b[H  ok    Genuine AMD\n\nVERIFIED\n"],
    ["JSON of another kind", '["VERIFIED"]'],
    ["fields that aren't text", '{"mode":"tee","channel":{"report":7},"genesis":{"x":"VERIFIED"}}'],
    ["a huge answer", "VERIFIED".repeat(300_000)],
  ])("never lets a server write the result, by sending %s", async (_what, body) => {
    const { code, output } = await verify(body);
    expect(code).toBe(1);
    expect(output).toContain("NOT VERIFIED");
    expect(output.replace("NOT VERIFIED", "")).not.toMatch(/VERIFIED|\u001b/);
  });
});
