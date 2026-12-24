import { createHash } from "node:crypto";

import { AttestationError } from "./snp.ts";

const SETTINGS = [
  "CD_ACME_DIRECTORY",
  "CD_DEPLOYMENT",
  "CD_IDENTITY_CLIENT_ID",
  "CD_IDLE_MINUTES",
  "CD_MAA_HOST",
  "CD_MODE",
  "CD_PORTAL_URL",
  "CD_PROFILE",
  "CD_PUBLIC_HOST",
  "CD_STORAGE_ACCOUNT",
  "CD_VAULT_NAME",
];

/**
 * SHA-256 of a policy without its settings and the layers of the app. It changes with the policy generator and
 * with the command or environment in the Dockerfile. Read the policy before replacing it.
 */
const POLICY_SHAPE = "6bd98a9c4eea9a705d3b59988d769daed9b3fde6206ecbc5ce69143201dd311c";

/**
 * Reads the settings from a policy and refuses one that differs from what Codi generates in anything but those and
 * the image. An extra variable such as NODE_OPTIONS would run other code in an image that is otherwise genuine.
 */
export function readPolicySettings(policy: string): Record<string, string> {
  const settings: Record<string, string> = {};
  let rest = policy;
  for (const name of SETTINGS) {
    const rule = new RegExp(
      `\\{"pattern":"${name}=([^"\\\\]*)","required":false,"strategy":"string"\\}`,
    );
    const match = rule.exec(rest);
    if (!match) throw new AttestationError(`The security policy does not fix ${name}`);
    settings[name] = match[1];
    rest = rest.replace(match[0], () => `{${name}}`);
  }
  rest = rest.replace(/"layers":\["[0-9a-f]{64}"(?:,"[0-9a-f]{64}")*\]/, '"layers":[]');

  const shape = createHash("sha256").update(rest).digest("hex");
  if (shape !== POLICY_SHAPE) {
    throw new AttestationError(
      `The security policy allows something that Codi doesn't need (shape ${shape})`,
    );
  }
  return settings;
}
