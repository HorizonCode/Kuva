# syntax=docker/dockerfile:1

FROM oven/bun:1 AS build
WORKDIR /app

COPY . .
RUN bun install --frozen-lockfile

FROM oven/bun:1-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production

# smartctl powers the optional SMART health checks in the admin panel. Fonts
# back the server-rendered social cards; the slim image otherwise has none.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends smartmontools fontconfig fonts-inter fonts-dejavu-core woff2 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build --chown=bun:bun /app/node_modules ./node_modules
COPY --from=build --chown=bun:bun /app/package.json ./package.json
COPY --from=build --chown=bun:bun /app/bun.lock ./bun.lock
COPY --from=build --chown=bun:bun /app/tsconfig.base.json ./tsconfig.base.json
COPY --from=build --chown=bun:bun /app/apps/api ./apps/api
COPY --from=build --chown=bun:bun /app/packages/captcha ./packages/captcha
COPY --from=build --chown=bun:bun /app/packages/lib ./packages/lib
COPY --from=build --chown=bun:bun /app/packages/postgres ./packages/postgres
COPY --from=build --chown=bun:bun /app/packages/realtime ./packages/realtime
COPY --from=build --chown=bun:bun /app/packages/redis ./packages/redis
COPY --from=build --chown=bun:bun /app/packages/shared ./packages/shared

RUN mkdir -p /data/uploads && chown -R bun:bun /data

USER bun
WORKDIR /app/apps/api

EXPOSE 3001
CMD ["bun", "src/index.ts"]
