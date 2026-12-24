#!/usr/bin/env bash
# Runs a Codi deployment.
#
#   deploy/codi.sh up <name> [config]        build, deploy and verify everything
#   deploy/codi.sh start|stop|status|logs <name>
#   deploy/codi.sh down <name>               delete every resource and purge the vault
#
# [config] is a file in config/ without its .json. The default, "demo", also deploys a mock CPTC portal.
# Settings:
#   LOCATION       Azure region (eastus)
#   IDLE_MINUTES   stop the container after this long without visitors (20)
#   IMAGE          use this published image, as ghcr.io/...@sha256:..., instead of a private registry
#   PROTECT_VAULT  1 makes the vault impossible to erase for 90 days; always on outside the demo config (0)
#   ACME_STAGING   1 uses Let's Encrypt's untrusted staging service (0)
set -euo pipefail
cd "$(dirname "$0")/.."

usage() {
  sed -n '2,/^set /{/^set /d;s/^# \{0,1\}//;p}' "$0"
  exit "${1:-0}"
}
say() { printf '\n== %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

readonly COMMAND="${1:-help}" NAME="${2:-}"
[[ "$COMMAND" =~ ^(help|-h|--help)$ ]] && usage
[[ "$NAME" =~ ^[a-z0-9-]{2,20}$ ]] || usage 2

readonly LOCATION="${LOCATION:-eastus}"
readonly GROUP="cd-$NAME"
readonly DEPLOYMENT="deployments/$NAME.json"
readonly POLICY="deployments/$NAME.policy"
readonly PLACEHOLDER="mcr.microsoft.com/azuredocs/aci-helloworld@sha256:456a1150aa41340a14c7be1342deda2cde9e6e7df9fde6b8a69de0ae04f92fad"
az account show >/dev/null 2>&1 || die "run 'az login' first"
SUFFIX="$(az account show --query id --output tsv | cat - <(echo "$GROUP") | sha256sum | cut -c1-10)"
readonly SUFFIX

deploy_template() { # <deployment name> <file> <parameters...>; prints outputs as JSON
  local errors attempt
  errors="$(mktemp)"
  for attempt in 1 2 3 4; do
    if az deployment group create --resource-group "$GROUP" --name "$1" --template-file "$2" \
      --parameters "${@:3}" --query properties.outputs --output json --only-show-errors 2>"$errors"; then
      rm "$errors"
      return
    fi
    # Azure asks for a retry while a container group is still starting or being deleted.
    grep -q "Transitioning" "$errors" || break
    [[ "$attempt" == 4 ]] || sleep 30
  done
  cat "$errors" >&2
  rm "$errors"
  die "deploying $2 failed"
}
output() { # <name>; reads the outputs of deploy_template
  python3 -c 'import json, sys; text = sys.stdin.read(); print(json.loads(text)[sys.argv[1]]["value"] if text else "")' "$1"
}
app_state() {
  az container show --resource-group "$GROUP" --name cd-app \
    --query 'instanceView.state' --output tsv 2>/dev/null || true
}
app_host() { python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["settings"]["CD_PUBLIC_HOST"])' "$DEPLOYMENT"; }

wait_until_ready() {
  local host="$1"
  for _ in $(seq 90); do
    curl --silent --insecure --max-time 4 "https://$host/healthz" >/dev/null && return
    case "$(app_state)" in
      Succeeded | Failed | Stopped)
        az container logs --resource-group "$GROUP" --name cd-app >&2 || true
        return 1
        ;;
    esac
    sleep 4
  done
  return 1
}

push_private_images() { # prints the app image and, for the demo, the portal image
  local registry="cd$SUFFIX.azurecr.io" config image
  config="$(mktemp -d)"
  az acr login --name "cd$SUFFIX" --expose-token --query accessToken --output tsv --only-show-errors |
    DOCKER_CONFIG="$config" docker login "$registry" \
      --username 00000000-0000-0000-0000-000000000000 --password-stdin >/dev/null 2>&1
  docker load --quiet --input image.tar >/dev/null
  docker tag codi:latest "$registry/app:latest"
  DOCKER_CONFIG="$config" docker push --quiet "$registry/app:latest" >/dev/null
  if [[ "$PROFILE" == demo ]]; then
    docker build --quiet --file deploy/mock-portal.Dockerfile --tag "$registry/portal:latest" . >/dev/null
    DOCKER_CONFIG="$config" docker push --quiet "$registry/portal:latest" >/dev/null
  fi
  rm -rf "$config"
  # The same image can have digests from other registries, too.
  for image in app portal; do
    [[ "$image" == app || "$PROFILE" == demo ]] || continue
    docker inspect --format '{{join .RepoDigests "\n"}}' "$registry/$image:latest" |
      grep -m1 "^$registry/$image@sha256:" || die "$registry has no digest for $image"
  done
}

deploy_mock_portal() { # <image> <identity>
  deploy_template portal deploy/mock-portal.bicep image="$1" \
    registryServer="cd$SUFFIX.azurecr.io" identityId="$2" dnsLabel="cd-portal-$SUFFIX" |
    output fqdn
}

up() {
  readonly PROFILE="${3:-demo}"
  [[ "$PROFILE" == demo && -n "${IMAGE:-}" ]] && die "the demo portal needs the private registry"
  [[ -z "${IMAGE:-}" || "$IMAGE" =~ @sha256:[0-9a-f]{64}$ ]] || die "IMAGE must end in @sha256:<digest>, because a tag can change"
  local portal_url
  portal_url="$(node --input-type=module -e '
    const { loadConfig } = await import(`${process.cwd()}/src/lib/config.ts`);
    try { console.log(loadConfig(process.argv[1]).portal.url); }
    catch (error) { console.error(error.message); process.exit(1); }' "$PROFILE")" ||
    die "config/$PROFILE.json is not ready"
  local private=true
  [[ -n "${IMAGE:-}" ]] && private=false

  mkdir -p deployments

  say "Building the image"
  deploy/build.sh image.tar 2>image.tar.log || { tail -30 image.tar.log >&2; die "the image did not build"; }

  say "Creating Azure resources in $GROUP"
  az group create --name "$GROUP" --location "$LOCATION" --tags project=codi \
    --output none
  local infra budget_start protect=false
  budget_start="$(az consumption budget list --resource-group "$GROUP" \
    --query "[?name=='cd-monthly'].timePeriod.startDate | [0]" --output tsv 2>/dev/null || true)"
  budget_start="${budget_start:-$(date -u +%Y-%m-01T00:00:00Z)}"
  [[ "${PROTECT_VAULT:-0}" == 1 || "$PROFILE" != demo ]] && protect=true
  infra="$(deploy_template infra deploy/infra.bicep suffix="$SUFFIX" createRegistry="$private" \
    protectVault="$protect" budgetStart="$budget_start" operatorObjectId="$(az ad signed-in-user show --query id --output tsv)")"
  IDENTITY_ID="$(output identityId <<<"$infra")"

  local image="${IMAGE:-}" registry=""
  if [[ "$private" == true ]]; then
    say "Pushing to the private registry"
    local images
    images="$(push_private_images)"
    image="$(sed -n 1p <<<"$images")"
    registry="cd$SUFFIX.azurecr.io"
  fi
  if [[ "$PROFILE" == demo ]]; then
    say "Starting the mock CPTC portal"
    portal_url="http://$(deploy_mock_portal "$(sed -n 2p <<<"$images")" "$(output portalIdentityId <<<"$infra")")"
    curl --silent --output /dev/null --max-time 5 --retry 20 --retry-delay 3 --retry-all-errors \
      "$portal_url" || die "the mock portal does not answer"
  fi

  say "Reserving the DNS name"
  az container delete --resource-group "$GROUP" --name cd-app --yes --output none 2>/dev/null || true
  local host
  host="$(deploy_template dns deploy/app.bicep image="$PLACEHOLDER" dnsLabel="cd-$NAME" settings='{}' sku=Standard |
    output fqdn)"
  az container delete --resource-group "$GROUP" --name cd-app --yes --output none

  say "Generating the security policy"
  local acme="acme-v02"
  [[ "${ACME_STAGING:-0}" == 1 ]] && acme="acme-staging-v02"
  local commit
  commit="$(git rev-parse HEAD)"
  if [[ -n "$(git status --porcelain -- . ':!deployments')" ]]; then
    [[ "$PROFILE" == demo ]] || die "commit your changes first, so that teams can check what they get"
    echo "There are uncommitted changes, so nobody can rebuild this deployment from a commit."
    commit=""
  fi
  python3 - "$DEPLOYMENT" <<PY
import json, sys
json.dump({"commit": "$commit" or None, "settings": {
    "CD_ACME_DIRECTORY": "https://$acme.api.letsencrypt.org/directory",
    "CD_DEPLOYMENT": "$NAME",
    "CD_IDENTITY_CLIENT_ID": "$(output identityClientId <<<"$infra")",
    "CD_IDLE_MINUTES": "${IDLE_MINUTES:-20}",
    "CD_MAA_HOST": "sharedeus.eus.attest.azure.net",
    "CD_MODE": "tee",
    "CD_PORTAL_URL": "$portal_url",
    "CD_PROFILE": "$PROFILE",
    "CD_PUBLIC_HOST": "$host",
    "CD_STORAGE_ACCOUNT": "$(output storageAccount <<<"$infra")",
    "CD_VAULT_NAME": "$(output vaultName <<<"$infra")",
}}, open(sys.argv[1], "w"), indent=2)
open(sys.argv[1], "a").write("\n")
PY
  local hash
  hash="$(deploy/policy.sh image.tar "$DEPLOYMENT" "$POLICY")"
  echo "$hash"

  say "Starting the confidential container"
  python3 - "$DEPLOYMENT" "$POLICY" >"$POLICY.parameters.json" <<PY
import json, sys
value = lambda v: {"value": v}
print(json.dumps({"parameters": {
    "image": value("$image"), "registryServer": value("$registry"), "dnsLabel": value("cd-$NAME"),
    "identityId": value("$IDENTITY_ID"), "policy": value(open(sys.argv[2]).read()),
    "settings": value(json.load(open(sys.argv[1]))["settings"]),
}}))
PY
  deploy_template app deploy/app.bicep "@$POLICY.parameters.json" >/dev/null
  rm "$POLICY.parameters.json"
  # Role assignments can take a few minutes to apply; until then the app exits instead of running unprotected.
  local attempt
  for attempt in 1 2 3 4; do
    wait_until_ready "$host" && break
    [[ "$attempt" == 4 ]] && die "the app did not start"
    sleep 45
    az container start --resource-group "$GROUP" --name cd-app
  done

  say "Publishing the wake-up page"
  local wake_url page
  wake_url="$(az rest --method post --query value --output tsv --url "https://management.azure.com/subscriptions/$(az account show --query id --output tsv)/resourceGroups/$GROUP/providers/Microsoft.Logic/workflows/cd-wake/triggers/request/listCallbackUrl?api-version=2019-05-01")"
  page="$(mktemp)"
  HOST="$host" WAKE_URL="$wake_url" python3 -c '
import os
page = open("deploy/wake.html").read()
print(page.replace("__HOST__", os.environ["HOST"]).replace("__WAKE_URL__", os.environ["WAKE_URL"]))' >"$page"
  az storage blob upload --account-name "cd$SUFFIX" --container-name site --name archivo.woff2 \
    --file src/app/fonts/archivo.woff2 --content-type font/woff2 --auth-mode login --overwrite \
    --output none --only-show-errors
  az storage blob upload --account-name "cd$SUFFIX" --container-name site --name index.html \
    --file "$page" --content-type 'text/html; charset=utf-8' --auth-mode login --overwrite \
    --output none --only-show-errors
  rm "$page"

  say "Verifying it the way a team would"
  node tools/verify.ts "https://$host" --policy "$POLICY" --check-only

  printf '\nCommit deployments/%s.* and push them, so that teams and GitHub Actions can check this server.\n' "$NAME"
  printf '\nShare this link:  https://cd%s.blob.core.windows.net/site/index.html\n' "$SUFFIX"
  printf 'Site:             https://%s\n' "$host"
  printf 'Policy SHA-256:   %s\n' "$hash"
}

down() {
  say "Deleting $GROUP"
  az group delete --name "$GROUP" --yes 2>/dev/null || true
  if ! az keyvault purge --name "cd-$SUFFIX" --location "$LOCATION" 2>/dev/null; then
    [[ -z "$(az keyvault list-deleted --query "[?name=='cd-$SUFFIX'].name" --output tsv 2>/dev/null)" ]] ||
      echo "The vault is protected, so its name stays reserved for 90 days. It costs nothing; use another name next time."
  fi
  [[ "$(az group exists --name "$GROUP")" == false ]] || die "$GROUP still exists"
  echo "Gone."
}

case "$COMMAND" in
  up) up "$@" ;;
  start)
    az container start --resource-group "$GROUP" --name cd-app
    wait_until_ready "$(app_host)" && echo "https://$(app_host)"
    ;;
  stop) az container stop --resource-group "$GROUP" --name cd-app ;;
  status) app_state ;;
  logs) az container logs --resource-group "$GROUP" --name cd-app ;;
  down) down ;;
  *) usage 2 ;;
esac
