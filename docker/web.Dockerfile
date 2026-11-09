# syntax=docker/dockerfile:1

FROM oven/bun:1 AS build
WORKDIR /app

COPY . .
RUN bun install --frozen-lockfile
RUN bun --bun run --cwd apps/web build

FROM oven/bun:1-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0

COPY --from=build --chown=bun:bun /app/node_modules ./node_modules
COPY --from=build --chown=bun:bun /app/package.json ./package.json
COPY --from=build --chown=bun:bun /app/bun.lock ./bun.lock
COPY --from=build --chown=bun:bun /app/apps/web/package.json ./apps/web/package.json
# Bun's isolated workspace install links app dependencies here, not at the root.
COPY --from=build --chown=bun:bun /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=build --chown=bun:bun /app/apps/web/build ./apps/web/build
COPY --from=build --chown=bun:bun /app/packages/captcha ./packages/captcha
COPY --from=build --chown=bun:bun /app/packages/shared ./packages/shared

USER bun
WORKDIR /app/apps/web

EXPOSE 3000
CMD ["bun", "./build/index.js"]
