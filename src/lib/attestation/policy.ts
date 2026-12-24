import { createHash } from "node:crypto";

import { AttestationError } from "./snp.ts";

/** Decides on the release of the storage key. Only Microsoft's own instance, because an operator can create others. */
export const ATTESTATION_HOST = "sharedeus.eus.attest.azure.net";
/** An address without a user name, path or anything else that could hide where it leads. */
export const PORTAL_URL = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/;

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
  if (settings.CD_MODE !== "tee" || settings.CD_MAA_HOST !== ATTESTATION_HOST) {
    throw new AttestationError("The security policy names another mode or attestation service");
  }
  if (!PORTAL_URL.test(settings.CD_PORTAL_URL)) {
    throw new AttestationError("The security policy has an unusual portal address");
  }
  return settings;
}
