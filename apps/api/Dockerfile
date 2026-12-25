# Two images from one build (ADRs 0004, 0020, 0021, 0055): the app (the default), which runs api
# and migrate, and `--target worker`, the same files plus the Chromium that makes PDFs.
# Build from the repo root: docker build -f apps/api/Dockerfile [--target worker] .
# No secret ever goes in here (no ARG/ENV values, no .env): they arrive when the container
# starts, because anyone who can pull an image can read every layer (docs/devops/secrets.md).

FROM node:24-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# pnpm at the version in package.json "packageManager".
RUN corepack enable
WORKDIR /repo

# Manifests first: the install layer is reused until a dependency changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/db/package.json packages/db/
COPY packages/print/package.json packages/print/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter @business-software/api...

COPY tsconfig.base.json ./
COPY packages packages
COPY apps/api apps/api
# deploy copies the api with only its production dependencies, workspace packages included.
RUN pnpm --filter @business-software/api build \
 && pnpm --filter @business-software/api deploy --prod /out

# Chromium comes before the app's files, so a deploy sends the server only the files that changed.
# Debian builds it for ARM64 (the server) and x86. "headless-shell" is Chromium without its window.
# The Lohit fonts draw a name typed in another Indian script; English and Hindi use the app's own.
FROM node:24-slim AS worker
# The app runs with node alone. npm and corepack only bring their own holes (the stage 10 scan).
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
# A new date installs the newest Chromium; an unchanged one reuses the built layer.
ARG PACKAGES_AS_OF=2026-12-25
RUN echo "Packages as of $PACKAGES_AS_OF" \
 && apt-get update \
 && apt-get install -y --no-install-recommends chromium-headless-shell \
      fonts-lohit-beng-bengali fonts-lohit-gujr fonts-lohit-guru fonts-lohit-knda \
      fonts-lohit-mlym fonts-lohit-orya fonts-lohit-taml fonts-lohit-telu \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production CHROMIUM_PATH=/usr/bin/chromium-headless-shell
WORKDIR /app
COPY --from=build /out ./
USER node
CMD ["node", "dist/worker.js"]

FROM node:24-slim AS app
# The app runs with node alone. npm and corepack only bring their own holes (the stage 10 scan).
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out ./
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
