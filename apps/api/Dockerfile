# syntax=docker/dockerfile:1.7
# Image multi-arch (linux/arm64 pour le Raspberry Pi 5, linux/amd64 pour le dev).
ARG BUN_VERSION=1.3

# ── Dépendances de production ────────────────────────────────────────────────
FROM oven/bun:${BUN_VERSION}-slim AS deps
WORKDIR /app
COPY package.json bun.lock ./
# sharp embarque libvips précompilé pour linux-arm64 (glibc) : pas de toolchain nécessaire.
RUN bun install --frozen-lockfile --production

# ── Tests (optionnel : `docker build --target test .`) ───────────────────────
FROM oven/bun:${BUN_VERSION}-slim AS test
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
COPY test ./test
RUN bun test && bunx tsc --noEmit

# ── Runtime ──────────────────────────────────────────────────────────────────
FROM oven/bun:${BUN_VERSION}-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3001 \
    DATA_DIR=/data \
    SQLITE_PATH=/data/sqlite/hub.db \
    ARTIFACTS_DIR=/data/artifacts

COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src

RUN mkdir -p /data/sqlite /data/artifacts && chown -R bun:bun /data
USER bun
VOLUME ["/data/sqlite", "/data/artifacts"]
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:3001/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["bun", "src/index.ts"]
