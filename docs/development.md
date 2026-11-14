# Development

The repository is a Bun workspace. Run the commands below from the repository root. This guide covers local development, the realtime design, tests, the project layout and the security model.

## Stack

| Layer    | Technology                                                                    |
| -------- | ----------------------------------------------------------------------------- |
| Runtime  | [Bun](https://bun.sh) 1.4                                                     |
| API      | Elysia, TypeBox validation, Eden Treaty types, sharp, Bun SQL + Drizzle ORM   |
| Web      | SvelteKit 3, Svelte 5 runes, Tailwind CSS v4, `@sveltejs/adapter-bun`, lucide |
| Data     | PostgreSQL 17, DragonflyDB for expiring invites, LISTEN/NOTIFY                |
| Delivery | Multi-stage Docker images, non-root `bun` processes, one-origin Caddy proxy   |

```
                    ┌────────────────────────────────────┐
  Browser  ────────▶│  caddy :3001 — one public origin   │
  ShareX/XerahS ────▶│    /         → web :3000           │
  scripts  ────────▶│  /api,/t,raw → api :3001 + WS      │──▶ PostgreSQL 17
                    └─────────────────┬──────────────────┘──▶ DragonflyDB (invites)
                                      │
                               /data/uploads ◀──────── cleanup (expired shares)
                            (named volume: originals + thumbs)
```

The API owns uploads, folders, favorites, trash, sessions, API keys and realtime. A separate cleanup worker removes expired uploads and frees their quota. Admin-issued invitation codes live in DragonflyDB with per-code TTLs; only their SHA-256 hashes are stored. The web app is a SvelteKit frontend that talks to the API through Eden Treaty. Public share pages (`/i/...`, `/f/...`, `/p/...`, `/l/...`) and folder pages (`/d/...`) are rendered server-side by the web app so they use the same components and theme as the rest of Kuva. The API provides the page data (`GET /api/shares/:shortId`, `GET /api/public/folders/:shortId`), raw bytes (`.../raw`), thumbnails (`/t/...` and `/d/.../thumb/...`) and Open Graph cards. The bundled Caddy service publishes web and API together on one origin and splits those paths accordingly.

## Local development without Docker

Requirements: Bun 1.4+, Docker (for the dev Postgres and DragonflyDB containers).

```bash
bun install

cp .env.example .env
# For local dev, leave DATABASE_URL/TEST_DATABASE_URL pointing at localhost:5432.
# Change POSTGRES_PASSWORD in .env and in both URLs to match.

# Starts Postgres and DragonflyDB; the init script creates the main and test databases.
docker compose -f docker-compose.dev.yml up -d

bun run db:migrate
bun run dev
```

To reset local development state, run `bun run dev:reset`. It stops the dev server started by `bun run dev`, removes the dev Postgres and Dragonfly volumes, recreates the containers, applies migrations and starts the app again. Uploaded files under `./data/uploads` are not removed.

- Web + API: http://localhost:3001
- API docs: http://localhost:3001/api/docs

`docker-compose.dev.yml` publishes Postgres on `POSTGRES_PORT` (default `5432`) and runs `docker/init-test-db.sql` once to create `kuva_test`. If another Postgres already uses 5432, change `POSTGRES_PORT`, `DATABASE_URL` and `TEST_DATABASE_URL` together.

`bun run dev` starts the API, web app and cleanup worker with hot reload and passes the root environment through. Vite serves the public `:3001` origin, renders `/i`, `/f`, `/p`, `/l` and `/d` through SvelteKit, and proxies `/api`, `/t`, `/og-card.png`, raw upload and folder download paths and the realtime WebSocket to an internal API on `:3002`. This also avoids inheriting a stray `PORT` from your shell. Individual workspaces:

```bash
bun run --cwd apps/api dev   # API on :3001
bun run --cwd apps/web dev   # web on :5173, proxying to :3001
bun run --cwd apps/cleanup dev
```

> **Storage path:** local dev writes to `./data/uploads` relative to the repository root (unless `STORAGE_PATH` is absolute), excluded from Git.

---

## Realtime architecture

Every authenticated browser opens `ws(s)://<APP>/api/ws` with the session cookie. The server validates the session and origin, subscribes the socket to `user:{id}` (and `admin` for administrators), and sends events only on those channels. There is no public broadcast channel.

```
API instance A ──publish──▶ local Bun pub/sub ──▶ sockets on A
      │
      └── pg_notify("kuva_events") ──▶ LISTEN on instances A/B/C
                                           │
                                 deliver to local sockets
```

- **Events:** `upload.created`, `upload.updated`, `upload.trashed`, `upload.restored`, `upload.deleted`, `upload.processing`, `upload.processed`, `upload.quarantined`, `upload.views`, `quota.updated`, `apikey.created`, `apikey.revoked`, `session.revoked`, `user.created`, `user.updated`, `user.deleted`, `invitation.created`, `invitation.revoked`, `system.stats` and `system.smart`.
- **Heartbeat:** server pings every 30s; sockets that miss 75s are closed. The client sends a keepalive ping every 25s.
- **Resilience:** the browser reconnects with exponential backoff and jitter (500ms → 15s), then fetches `/api/realtime/sync` and replaces local state. Any events missed while disconnected are reconciled by that snapshot.
- **Limits:** inbound messages are capped at 512 bytes and 30 per minute per socket. Real events are server-to-client; clients only send ping/pong.
- **Multi-instance:** set a unique `INSTANCE_ID` per API replica. Every event is delivered locally and mirrored through PostgreSQL NOTIFY; listeners ignore envelopes from their own instance. Payloads above 7.8 KB are refused rather than failing silently at the Postgres limit.
- **Session revocation:** revoking a session publishes `session.revoked`; the matching tab clears auth and redirects to login. The API also closes that session's sockets.

The frontend keeps a live file browser, quota meter, admin user and invitation lists, and system stats store, with optimistic delete operations that roll back if the API rejects them. Folder and favorite lists refresh from their API endpoints.

---

## Tests

The suite uses a **separate database and Redis database**, and removes its test storage after running.

```bash
# Postgres with kuva_test (the init script only runs on a fresh volume)
docker compose -f docker-compose.dev.yml up -d

bun test
```

`apps/api/test/preload.ts` requires `TEST_DATABASE_URL`, points the API at it, and applies migrations before suites load. Tests truncate the database between cases. They cover:

- API-key image upload success and returned URLs/thumbnail/deletion token;
- SVG source preservation, rasterised thumbnails and sandboxed delivery;
- file-signature rejection of non-images (renamed files are not enough);
- arbitrary file upload/download headers;
- text paste naming, escaped HTML and raw text delivery;
- URL share-link creation and share-page rendering;
- password-protected images encrypted at rest, unlock form/cookie and decrypted delivery;
- post-upload share management: disabling/re-enabling links, editing expiry, setting, rotating and removing passwords with re-encryption;
- view counting for images, files, pastes and links;
- lifetime download limits enforced atomically on file, image and paste deliveries;
- preview-free image, file, paste and link shares that redirect to their content or destination;
- expiry storage, access before expiry and `404` after expiry;
- rejection of past or invalid expiry timestamps;
- cleanup of expired rows, originals, thumbnails and quota usage while active shares remain,
  plus recovery of uploads left in `processing` by an interrupted worker;
- trash lifecycle: hiding uploads from the normal list, restore, permanent deletion, previews of trashed content and emptying the trash;
- permanent-deletion tombstones: missed-event replay, duplicate delivery, replica leases, fanout-failure retention, pending-safe row-cap trimming and durable filesystem cleanup retries;
- nested folder creation, folder contents and breadcrumbs, uploads assigned with `X-Kuva-Folder-Id`, password-protected public folder browsing and bulk moves into folders;
- one-time image, file, paste and link consumption with `404` on the second read;
- protected paste/link encryption with no plaintext preview or target in the DTO;
- invitation code creation, rate-limited pre-registration verification, timed expiry metadata, single-use registration, rollback after a duplicate username, admin-only access and live creation/revocation events delivered to every admin;
- one-time proof-of-work browser checks on login, invitation verification and registration, including purpose binding, Argon2id WASM proofs, canvas/WebGL, environment sanity, pointer/keyboard events, interaction, timing, server-side minimum challenge age, local confidence scoring, signed visual fallback, automation, tamper and replay rejection;
- `.sxcu` generation for all four ShareX destination types and XerahS source tracking;
- authenticated WebSocket delivery only to the uploader's private channel;
- rejection of unauthenticated WebSocket upgrades.

The `bun test` script uses `--preload ./apps/api/test/preload.ts`. Do not point `TEST_DATABASE_URL` at production.

Run the full project checks:

```bash
bun run check       # shared, captcha, Postgres/Redis connectors, backend lib, API, cleanup and Svelte diagnostics
bun run lint
bun run format:check
bun run build
```

---

## Project structure

```
apps/
  api/                 Elysia API, Drizzle migrations, sharp pipeline, WebSockets
    drizzle/           Generated SQL migrations + journal
    src/
      db/              migration runner
      lib/             auth, image validation, rate limiting, errors
      realtime/        auth macros, /api/ws
      routes/          auth, uploads, folders, favorites, keys, admin, sync, image and folder pages
      services/        upload/folder/view/stat/admin logic
    test/              preload + integration/WebSocket tests
  cleanup/             scheduled expiry worker (separate container)
  web/                 SvelteKit + Svelte 5 + Tailwind v4
    src/lib/           Eden client, auth/file/admin/toast stores, realtime client
    src/routes/        landing, login/setup, app shell, files/favorites/trash, upload, public upload/folder viewers, settings, admin
packages/
  shared/              TypeBox DTOs, realtime event union, constants, utilities
  captcha/             self-hosted proof-of-work, browser preflight checks and Svelte check box
  postgres/            pooled Bun SQL + Drizzle connector
  redis/               ioredis connector for DragonflyDB
  realtime/            WebSocket hub and PostgreSQL LISTEN/NOTIFY bridge
  lib/                 backend config, DB schema, storage, invites, quota, expiry sweep
docker/                API/cleanup/web Dockerfiles, Caddyfile, dev test-database init
install.sh             Curl-friendly bootstrap for the Node installer
scripts/installer/     Node.js + Inquirer installer (prompts, secrets, build, health-check)
docker-compose.yml     Production-style Caddy + web + API + cleanup + Postgres
docker-compose.dev.yml Postgres + DragonflyDB, with kuva_test
```

---

## Security model

- **Invitation-only registration.** Admins issue single-use codes with a TTL; codes are hashed in DragonflyDB and claimed atomically. Admins can also create users directly. The first-run endpoint is protected by an advisory lock and refuses after the first account.
- **Passwords** are Argon2id (`Bun.password`). Session and API-key secrets are stored only as SHA-256 hashes salted with `SESSION_SECRET`.
- **Cookies** are `HttpOnly`, `SameSite=Lax`, scoped to `/`, and `Secure` when the public origin is HTTPS. All mutations are same-origin/cookie-authenticated or API-key-authenticated.
- **Ownership:** file, folder and share queries and mutations are scoped to the authenticated user; admins can manage users and uploads explicitly.
- **Uploads:** size limit, pixel limit, magic-byte type detection, sharp decode, metadata stripping, generated thumbnails, short random IDs. Filenames are sanitized and never used as filesystem paths.
- **Rate limits:** failed logins per IP+username, invitation-code checks per IP, and uploads per user, plus per-socket message budgets.
- **Bot checks:** login, invitation verification and registration require a signed, expiring, purpose-bound proof-of-work challenge, a challenge-bound Argon2id proof computed by `hash-wasm`'s WebAssembly module, local canvas/WebGL and environment checks, pointer/keyboard event counts, and interaction and timing checks. The verifier combines those signals into a local human-confidence score; below 0.5 it requests a random signed visual check (click the star, named-color circle, or odd shape) instead of failing immediately. The verifier also enforces a 250 ms minimum challenge age server-side. Challenge issuance is rate-limited, and Dragonfly atomically records consumed challenges so a proof cannot be replayed across API processes. The browser solves the SHA-256 proof with Web Crypto; the Argon2id proof uses 8 MiB and two passes. There is no third-party captcha, tracker or remote request. Client signals and the visual answer are friction, not a trusted hardware attestation, so rate limits remain authoritative.
- **CORS/WS:** the public URL from Admin → Instance → Network is accepted, with `BASE_URL`/`WEB_ORIGIN` as the fallback; WebSocket upgrades validate the session and origin.
- **Public by share link:** `/i`, `/t`, `/f`, `/p`, `/l` and `/d` routes, including folder raw/thumbnail URLs, are intentionally unauthenticated so links work. The short ID is the capability; treat it accordingly. Deleting an upload or folder invalidates its link.
- **Private shares:** disabling an upload or folder share returns `404` to visitors, but its signed-in owner can still preview it without counting a view. Folder listings only include uploads whose own links are public.
- **Protected shares:** password-protected content is encrypted at rest with AES-256-GCM using a scrypt-derived key that is never persisted. Only an Argon2id password hash and salt are stored. After unlock, an HttpOnly cookie carries the wrapped key for that share for 30 minutes. One-time shares are claimed atomically on first read and deleted with their files.
- **Safe content types:** raster images are re-encoded and served inline; SVG sources are kept byte-for-byte and served with `nosniff` and a sandboxing CSP that blocks scripts and network loads; arbitrary files always download with `Content-Disposition: attachment` and `nosniff`; pastes are escaped on their HTML page; URL share links only accept `http`/`https`.

Never expose the PostgreSQL port publicly. The production compose does not publish it.

---
