FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6
WORKDIR /portal
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 LISTEN_HOST=0.0.0.0 PORT=80
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable pnpm && pnpm install --frozen-lockfile --prod
COPY test ./test
CMD ["node", "test/mock-portal/server.ts"]
