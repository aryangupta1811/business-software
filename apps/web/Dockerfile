# The web app: Vite builds static files, Caddy serves them and passes /api to the api
# container, the same job Caddy does on the server (ADR 0011).
# Build from the repo root: docker build -f apps/web/Dockerfile .
# No secret is needed or allowed here: everything in the build ends up in the browser.

FROM node:24-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# pnpm at the version in package.json "packageManager".
RUN corepack enable
WORKDIR /repo

# Manifests first: the install layer is reused until a dependency changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/print/package.json packages/print/
RUN pnpm install --frozen-lockfile --filter @business-software/web...

COPY tsconfig.base.json ./
COPY apps/web apps/web
# The form schemas, read from their TypeScript source (vite.config.ts, 'source' condition).
COPY packages/shared packages/shared
# The bill template and its print stylesheets, also from source.
COPY packages/print packages/print
RUN pnpm --filter @business-software/web build

# Caddy is one static Go binary, so Alpine's musl doesn't matter here (unlike Node and
# PostgreSQL, ADRs 0019 and 0020).
FROM caddy:2.11-alpine
# Security fixes Alpine published after Caddy's image was built. A new date fetches newer ones; an
# unchanged one reuses the built layer.
ARG PACKAGES_AS_OF=2026-12-25
RUN echo "Packages as of $PACKAGES_AS_OF" && apk upgrade --no-cache
# Not root: a user that owns only Caddy's own state folders.
RUN addgroup -S web && adduser -S -G web web && chown -R web:web /data /config
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv
RUN caddy validate --config /etc/caddy/Caddyfile
USER web
# 8080 locally (plain HTTP). On the server, SITE_ADDRESS is set and Caddy listens on 80 and
# 443 instead: Docker lets a non-root process bind ports below 1024 inside a container.
EXPOSE 8080 80 443
