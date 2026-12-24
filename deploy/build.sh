#!/usr/bin/env bash
# Builds the production image reproducibly into an OCI archive and prints its digest.
# Usage: deploy/build.sh [output.tar] [--no-cache]
set -euo pipefail
cd "$(dirname "$0")/.."

readonly OUTPUT="${1:-image.tar}"
readonly BUILDKIT="moby/buildkit:v0.35.2@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c"
readonly BUILDER="codi-${BUILDKIT: -12}" # another version gets a builder of its own

docker buildx inspect "$BUILDER" >/dev/null 2>&1 ||
  docker buildx create --name "$BUILDER" --driver docker-container --driver-opt "image=$BUILDKIT" >/dev/null
docker buildx inspect "$BUILDER" | grep -qF "image=\"$BUILDKIT\"" || {
  echo "The builder $BUILDER does not use the pinned BuildKit. Remove it with: docker buildx rm $BUILDER" >&2
  exit 1
}

SOURCE_DATE_EPOCH=0 docker buildx build \
  --builder "$BUILDER" \
  --platform linux/amd64 \
  --provenance=false \
  --sbom=false \
  --file deploy/Dockerfile \
  --output "type=docker,dest=$OUTPUT,rewrite-timestamp=true,name=codi:latest" \
  --metadata-file "$OUTPUT.json" \
  "${@:2}" .

python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["containerimage.config.digest"])' "$OUTPUT.json"
