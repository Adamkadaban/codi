import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { readPolicySettings } from "@/lib/attestation/policy";

const fixture = (name: string) =>
  readFileSync(path.join(import.meta.dirname, "../fixtures/attestation", name), "utf8");
const policy = Buffer.from(fixture("deployed.policy"), "base64").toString("utf8");

describe("readPolicySettings", () => {
  it("reads the settings of a real deployment, whatever its image", () => {
    const otherImage = policy.replace(/"layers":\["[0-9a-f]{64}"/, `"layers":["${"0".repeat(64)}"`);
    expect(otherImage).not.toBe(policy);
    expect(readPolicySettings(otherImage)).toMatchObject({ CD_PROFILE: "demo", CD_MODE: "tee" });
  });

  it.each([
    [
      "an extra variable",
      policy.replace(
        '"env_rules":[',
        '"env_rules":[{"pattern":"NODE_OPTIONS=--import=data:text/javascript,1","required":false,"strategy":"string"},',
      ),
    ],
    ["another command", policy.replace("/srv/main.js", "/srv/other.js")],
    [
      "a second value for a setting",
      policy.replace(
        '"env_rules":[',
        '"env_rules":[{"pattern":"CD_PORTAL_URL=https://evil.example","required":false,"strategy":"string"},',
      ),
    ],
    [
      "a setting the host can choose",
      policy.replace(/(CD_PORTAL_URL=[^"]*","required":false,"strategy":)"string"/, '$1"re2"'),
    ],
    [
      "a way into the container",
      policy.replace('"exec_processes":[]', '"exec_processes":[{"command":["sh"],"signals":[]}]'),
    ],
    [
      "log access",
      policy.replace("allow_runtime_logging := false", "allow_runtime_logging := true"),
    ],
  ])("refuses %s", (_change, changed) => {
    expect(changed).not.toBe(policy);
    expect(() => readPolicySettings(changed)).toThrow(/doesn't need|does not fix/);
  });

  it.each([
    ["CD_MAA_HOST", "sharedevil.eus.attest.azure.net"],
    ["CD_MODE", "local"],
    ["CD_PORTAL_URL", "https://scoring.cp.tc@evil.example"],
    ["CD_PORTAL_URL", "https://evil.example/?https://scoring.cp.tc"],
  ])("refuses %s=%s", (name, value) => {
    const changed = policy.replace(new RegExp(`${name}=[^"]*`), `${name}=${value}`);
    expect(changed).toContain(value);
    expect(() => readPolicySettings(changed)).toThrow(/names another|unusual portal/);
  });

  it("refuses rules that only have to match part of a variable", () => {
    const { channel } = JSON.parse(fixture("live-response.json")) as {
      channel: { securityPolicy: string };
    };
    const old = Buffer.from(channel.securityPolicy, "base64").toString("utf8");
    expect(() => readPolicySettings(old)).toThrow(/doesn't need/);
  });
});
