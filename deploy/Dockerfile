# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# Every input is pinned, so anyone can rebuild this image and get the same layers. See docs/reproducible-builds.md.

ARG NODE=node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6
ARG DEBIAN=debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
ARG SKR=mcr.microsoft.com/aci/skr:2.17@sha256:1c02119f483aadafc6cf7d90917dc101eb77cb4af871d32f5df73c9b50f621c1

FROM ${NODE} AS node

FROM ${SKR} AS skr

FROM node AS build
WORKDIR /build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NEXT_TELEMETRY_DISABLED=1
# Unused by the app (it has no server actions); fixed only so that the build is reproducible.
ENV NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable pnpm && pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && node tools/finish-build.ts && cp -r .next/static .next/standalone/.next/static \
  && chmod -R u=rwX,go=rX dist config package.json .next/standalone # git checkouts differ in file modes

FROM ${DEBIAN} AS runtime
ARG DEBIAN_SNAPSHOT=20261215T000000Z
RUN set -eux; \
    rm -f /etc/apt/sources.list.d/*; \
    for suite in "debian trixie" "debian trixie-updates" "debian-security trixie-security"; do \
      set -- $suite; \
      echo "deb [check-valid-until=no] http://snapshot.debian.org/archive/$1/$DEBIAN_SNAPSHOT $2 main"; \
    done > /etc/apt/sources.list; \
    apt-get update -o Acquire::Retries=5; \
    apt-get install -y --no-install-recommends -o Acquire::Retries=5 \
      ca-certificates chromium-headless-shell fonts-liberation; \
    rm -rf /var/lib/apt/lists/* /var/cache/* /var/log/* /etc/machine-id /var/lib/dbus/machine-id; \
    for user in app:1000 worker:1001 browser:1002; do \
      useradd --uid "${user#*:}" --no-create-home --shell /usr/sbin/nologin "${user%:*}"; \
    done; \
    rm -f /etc/passwd- /etc/shadow- /etc/group- /etc/gshadow- /etc/subuid- /etc/subgid-; \
    sed -Ei 's/^(app|worker|browser):!:[0-9]*:/\1:!:0:/' /etc/shadow

FROM runtime AS report
RUN apt-get update -o Acquire::Retries=5 \
  && apt-get install -y --no-install-recommends -o Acquire::Retries=5 gcc libc6-dev
COPY server/snp-report.c ./
RUN gcc -Wall -Wextra -Werror -O2 -static -s -Wl,--build-id=none -o /snp-report snp-report.c

FROM runtime
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=skr /bin/skr /usr/local/bin/skr
COPY --from=report /snp-report /usr/local/bin/snp-report
COPY --chmod=755 server/portal-browser.sh /usr/local/bin/portal-browser

ENV NODE_ENV=production CHROMIUM_PATH=/usr/bin/chromium-headless-shell
WORKDIR /srv
COPY --from=build /build/dist/main.js ./main.js
COPY --from=build /build/package.json ./package.json
COPY --from=build /build/.next/standalone ./app
COPY --from=build /build/config ./app/config
EXPOSE 80 443
CMD ["/usr/local/bin/node", "/srv/main.js"]
