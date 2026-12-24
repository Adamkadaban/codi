#!/usr/bin/env bash
# Generates the security policy for an image and its settings. Same inputs, same policy, same hash.
# Usage: deploy/policy.sh <image.tar> <deployment.json> <output.policy>
set -euo pipefail

readonly IMAGE_TAR="$(realpath "$1")" DEPLOYMENT="$2" OUTPUT="$3"
readonly CONFCOM_VERSION="2.0.1"

installed="$(az extension show --name confcom --query version --output tsv 2>/dev/null || true)"
if [[ "$installed" != "$CONFCOM_VERSION" ]]; then
  echo "Install the pinned policy tool: az extension add --name confcom --version $CONFCOM_VERSION" >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
python3 - "$DEPLOYMENT" "$work/input.json" <<'PY'
import json, sys

settings = json.load(open(sys.argv[1]))["settings"]
json.dump(
    {
        "version": "1.0",
        "containers": [
            {
                "name": "app",
                "properties": {
                    "image": "codi:latest",
                    "command": ["/usr/local/bin/node", "/srv/main.js"],
                    "environmentVariables": [
                        {"name": name, "value": value} for name, value in sorted(settings.items())
                    ],
                },
            }
        ],
    },
    open(sys.argv[2], "w"),
)
PY
az confcom acipolicygen --input "$work/input.json" --tar "$IMAGE_TAR" --omit-id --outraw \
  --only-show-errors | python3 deploy/anchor-policy.py >"$work/policy.rego"
node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const { readPolicySettings } = await import(`${process.cwd()}/src/lib/attestation/policy.ts`);
  try { readPolicySettings(readFileSync(process.argv[1], "utf8")); }
  catch (error) { console.error(error.message); process.exit(1); }' "$work/policy.rego"
base64 --wrap=0 "$work/policy.rego" >"$OUTPUT"
sha256sum "$work/policy.rego" | cut -d' ' -f1
