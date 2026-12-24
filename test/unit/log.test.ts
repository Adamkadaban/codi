import { expect, it, vi } from "vitest";

import { logFailure } from "@/lib/log";

it("logs where something failed, but never the message, which may quote an upload", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  logFailure("Unexpected error", new TypeError("Password Zebra\n    at the bank"));
  const line = String(log.mock.calls[0][0]);
  expect(line).toMatch(/^Unexpected error: TypeError\n\s+at .*log\.test\.ts/);
  expect(line).not.toContain("Zebra");
  log.mockRestore();
});
