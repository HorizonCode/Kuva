# Self-hosting Kuva

This is the long-form deployment guide: requirements, the guided installer, the manual Docker setup, configuration, TLS, backups and common failures. For the short version, see the [README](../README.md#quick-start).

## Requirements

- Docker + Docker Compose for the recommended install.
- `curl`, `git` and Node.js 20.17+ (with npm) for the guided installer.
- Bun 1.4+, PostgreSQL 17 and DragonflyDB for local development without Docker.
- A reverse proxy with TLS for any public deployment (WebSocket support required).

---

## Guided install

The installer is a Node.js application using Inquirer for prompts. `install.sh` is a small curl-friendly bootstrap that downloads or finds the source, installs the installer's prompt dependency, and hands off to the Node flow. A new install walks through ten numbered steps: prerequisites, settings, files location, a review, source download, `.env` generation, validation, image build, startup and health verification. The files location step offers the Docker-managed `kuva-uploads` volume, an interactive folder browser, or a manually entered host path. A chosen host folder is created and checked for write access and free space, and the build/start confirmation comes after the settings review and configuration validation. If a preserved `kuva-postgres` volume is found, the installer keeps its data and resets the database role password to the new `.env` value before starting the API. An update uses eight: prerequisites, review, source refresh, validation, build, database migration, restart and verification. An uninstall uses three: prerequisites, review and removal. In an interactive uninstall the installer asks separately whether to delete the PostgreSQL database and Dragonfly data; the default keeps them.

On a machine with Docker, Docker Compose v2, `git`, `curl`, Node.js 20.17+ and npm, clone the repository with an account that has access and run the installer:

```bash
git clone https://github.com/HorizonCode/Kuva.git
cd Kuva
./install.sh
```

The installer offers to use the checkout it is running from. Press Enter to accept that directory, port `3001` and `http://localhost:3001`. If that directory already has a `.env`, the installer detects the existing installation and asks whether to update it in place.

The repository is currently private, so the one-line bootstrap cannot fetch the raw script anonymously. Once it is public, the bootstrap works without a checkout:

```bash
curl -fsSL https://raw.githubusercontent.com/HorizonCode/Kuva/main/install.sh | bash
```

When the script is piped, the bootstrap reopens the terminal so the Inquirer prompts still work. For an unattended remote install:

```bash
curl -fsSL https://raw.githubusercontent.com/HorizonCode/Kuva/main/install.sh | \
  bash -s -- --yes --url https://kuva.example.com
```

To update an existing installation, run the installer from its checkout:

```bash
./install.sh --update
```

The update preserves `.env` and the data volumes, fast-forwards a clean Git checkout when possible, rebuilds images, restarts services and verifies health. Use `./install.sh --update --yes` for an unattended update. See [Updating](#updating) for the manual alternative.

The installer stops with an explanation if a step fails and never overwrites an existing `.env`. If an earlier run stopped after cloning, re-running with the same directory and repository continues from that checkout. In unattended mode, an existing installation requires the explicit `--update` flag.

For unattended installs, pass `--yes` and supply the settings as flags or environment variables:

```bash
./install.sh --yes --url https://kuva.example.com
```

| Option             | Environment       | Description                                                                      |
| ------------------ | ----------------- | -------------------------------------------------------------------------------- |
| `--dir PATH`       | `KUVA_DIR`        | Install directory (default `$HOME/kuva`).                                        |
| `--repo URL`       | `KUVA_REPO`       | Git clone URL or GitHub `owner/repo` (default `HorizonCode/Kuva`).               |
| `--branch NAME`    | `KUVA_BRANCH`     | Branch or tag to install (default `main`).                                       |
| `--port PORT`      | `KUVA_PORT`       | Public port for the Caddy proxy (default `3001`).                                |
| `--url URL`        | `KUVA_URL`        | Public HTTP(S) origin used for links and Open Graph tags.                        |
| `--timeout SECS`   | `KUVA_TIMEOUT`    | Seconds to wait for a healthy install (default `300`).                           |
| `--source-dir DIR` | `KUVA_SOURCE_DIR` | Use an existing checkout instead of cloning.                                     |
| `--files-dir PATH` | `KUVA_FILES_DIR`  | Host directory for uploaded files (default: named volume).                       |
| `--update`         | `KUVA_UPDATE`     | Update an existing installation in place.                                        |
| `--uninstall`      | `KUVA_UNINSTALL`  | Remove containers and network; interactively asks about database/Dragonfly data. |
| `--purge`          | `KUVA_PURGE`      | With `--uninstall`, also delete all data volumes and `.env`.                     |
| `--no-start`       | —                 | Write `.env` without building or starting containers.                            |
| `-y`, `--yes`      | —                 | Unattended mode; never prompt.                                                   |
| `--interactive`    | —                 | Force prompts even when stdout is redirected.                                    |
| `-h`, `--help`     | —                 | Show every option.                                                               |

`KUVA_REPO_URL` is also accepted as a full clone URL and overrides `KUVA_REPO`. Remote installs default to `HorizonCode/Kuva`; use `--repo` or `KUVA_REPO` to install a fork. Running `./install.sh` from an existing checkout configures that checkout; `KUVA_SOURCE_DIR=/path` selects one explicitly. `KUVA_UPDATE=1`, `KUVA_UNINSTALL=1` and `KUVA_PURGE=1` are equivalent to `--update`, `--uninstall` and `--purge`; `KUVA_FILES_DIR` is equivalent to `--files-dir`, and relative files paths resolve from the install directory. Updates ignore `--port`, `--url` and `--files-dir` because the existing `.env` is preserved. The bootstrap installs the installer's prompt dependencies into `scripts/installer/node_modules` on first use. The generated `.env` is mode 600, contains a generated database password and session secret, and is never printed.

## Quick start with Docker

```bash
# From the repository root
cp .env.example .env
# Set a strong POSTGRES_PASSWORD and SESSION_SECRET in .env:
#   openssl rand -base64 48
$EDITOR .env

docker compose up -d --build
```

Open **http://localhost:3001**. The first page redirects to first-run setup; create the administrator account. The API's OpenAPI docs are at **http://localhost:3001/api/docs**.

What the compose stack does:

- `postgres` — PostgreSQL 17, healthy-gated, **not published to the host**, named volume `kuva-postgres`.
- `dragonfly` — DragonflyDB for hashed, expiring invitation codes, named volume `kuva-dragonfly`.
- `clamav` — ClamAV virus scanner, started by default with signature data on named volume `kuva-clamav`.
- `api` — migrations on boot, non-root Bun process, uploads on named volume `kuva-uploads` or the `UPLOADS_HOST_PATH` bind mount, health check `/api/health`; internal port `3001` only.
- `cleanup` — separate non-root Bun worker that deletes expired uploads, files and quota usage on a schedule.
- `web` — SvelteKit built with `@sveltejs/adapter-bun`, health check `/healthz`; internal port `3000` only.
- `caddy` — the only published service. It listens on `APP_PORT` (default `3001`), routes `/api`, `/t`, `/og-card.png`, upload raw paths under `/i`, `/f` and `/p`, and folder raw/thumbnail paths under `/d` to the API, and share pages (`/i`, `/f`, `/p`, `/l`), folder pages (`/d`) plus everything else to the web app.

Stop with `docker compose down`. This keeps all volumes and host bind directories. To remove everything (including images, database and outstanding invitations), use `docker compose down -v` — only when you mean it; a bind-mounted upload directory on the host is not removed.

### One public origin

The bundled Caddy proxy publishes one port. The web app, API, image links and WebSocket all share it:

```dotenv
BASE_URL=http://localhost:3001          # fallback app/API/image origin
WEB_ORIGIN=http://localhost:3001        # fallback CORS + WebSocket origin
PUBLIC_API_URL=                         # empty = current origin
APP_PORT=3001                           # the one published compose port
```

For a real domain, terminate TLS in front of the stack and set `BASE_URL` to the public HTTPS origin. You can also set the public origin during first-run setup or later in **Admin → Instance → Network**; that stored value overrides `BASE_URL`/`WEB_ORIGIN` at runtime. Kuva's image links and Open Graph tags use the effective public origin. The API and web app should not be exposed on separate public origins.

### Updating

From the installation checkout, use the installer:

```bash
./install.sh --update
```

It detects the existing `.env`, leaves it and the data volumes untouched, fast-forwards a clean Git checkout when possible, rebuilds the images, aligns the preserved database role password with `.env`, applies any pending database migrations, restarts the services and waits for the API health endpoint. Add `--yes` for an unattended update. If the checkout has local changes, the installer skips `git pull` and rebuilds the current files; commit or stash them first when you want the latest source.

Without the installer, the equivalent manual update is:

```bash
git pull
docker compose up -d --build
```

To move uploads to a host directory, stop the file-writing services, copy the existing volume contents, set `UPLOADS_HOST_PATH` in `.env`, and start the stack:

```bash
docker compose stop api cleanup
mkdir -p /srv/kuva/uploads
docker compose cp api:/data/uploads/. /srv/kuva/uploads/
# Add UPLOADS_HOST_PATH=/srv/kuva/uploads to .env
docker compose up -d
```

The directory must be writable by the container's `bun` user. The old named volume is left intact; remove it only after verifying the new location. New installs can set this with `--files-dir`; updates preserve `.env`.

If the API reports `password authentication failed for user "kuva"` after a reinstall, the preserved database volume has a different password than `.env`. Run `./install.sh --update`; it aligns the database role password with `.env` before restarting the API.

Migrations run automatically inside the API container. The API image includes the generated Drizzle migration journal and SQL.

### Uninstalling

To remove the containers and network without touching your data:

```bash
./install.sh --uninstall
```

This runs `docker compose down --remove-orphans`. It keeps `.env`, the named volumes, host upload directories and the source checkout, so running the installer again afterwards starts from the existing configuration. A later install detects the preserved database and aligns its password with the new `.env` instead of failing authentication.

In an interactive uninstall, the installer also asks whether to delete the PostgreSQL database and Dragonfly data. The default is no. Choosing yes removes only the `kuva-postgres` and `kuva-dragonfly` volumes; `.env`, uploaded files and Caddy data are preserved.

To delete all data volumes and `.env` as well:

```bash
./install.sh --uninstall --purge
```

`--purge` runs `docker compose down -v --remove-orphans` and then removes `.env`; it cannot be undone. A bind-mounted upload directory (`UPLOADS_HOST_PATH`/`--files-dir`) is never deleted, and neither are the checkout or the Docker images. `--yes` is required when there is no terminal; an unattended uninstall keeps data unless `--purge` is also given. Select another installation with `--dir`/`KUVA_DIR`. `--purge` requires `--uninstall`, and `--update` cannot be combined with `--uninstall`.

The manual equivalent for the non-destructive path is `docker compose down --remove-orphans`. To remove only the PostgreSQL and Dragonfly volumes, run `docker volume rm kuva_kuva-postgres kuva_kuva-dragonfly`; add `-v` to `down` only when you mean to delete all data.

---

## Configuration

All variables are documented in [`.env.example`](../.env.example). The important ones:

| Variable                                      | Default                          | Purpose                                                                                                       |
| --------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `BASE_URL`                                    | `http://localhost:3001`          | Fallback public app/API/image origin until one is set in Admin → Instance → Network.                          |
| `WEB_ORIGIN`                                  | `http://localhost:3001`          | Fallback credentialed CORS + WebSocket origin. The stored public URL overrides both.                          |
| `PUBLIC_API_URL`                              | empty                            | API base URL read by the web app. Empty means same-origin; proxy routes API paths.                            |
| `INTERNAL_API_URL`                            | `http://api:3001`                | Server-side API origin used by SvelteKit share page loads and the unlock action. Dev sets it automatically.   |
| `APP_PORT`                                    | `3001`                           | The single published port for the bundled Caddy proxy.                                                        |
| `DATABASE_URL`                                | —                                | PostgreSQL URL for the API. Required.                                                                         |
| `TEST_DATABASE_URL`                           | —                                | Separate database for `bun test`.                                                                             |
| `REDIS_URL`                                   | `redis://localhost:6379`         | DragonflyDB URL for invitation codes. Compose uses `redis://dragonfly:6379`.                                  |
| `DRAGONFLY_PORT` / `TEST_REDIS_URL`           | `6379` / DB `15`                 | Dev container port and the isolated Redis database used by tests.                                             |
| `SESSION_SECRET`                              | —                                | Signs session/key hashes. Required in production; use `openssl rand -base64 48`.                              |
| `STORAGE_PATH`                                | `./data/uploads`                 | Original and thumbnail directory. Compose overrides to `/data/uploads`.                                       |
| `STORAGE_LOW_SPACE_PERCENT`                   | `90`                             | Admin warning threshold for uploads-volume usage. Must be between 1 and 100.                                  |
| `SMART_DEVICE`                                | empty                            | Optional uploads block device for SMART checks; empty resolves it from `STORAGE_PATH`.                        |
| `SMART_DEVICE_TYPE`                           | empty                            | Optional smartctl `-d` type (`scsi`, `sat`, `ata`, `nvme`) when auto-detection fails.                         |
| `SMART_CHECK_INTERVAL_MS`                     | `900000`                         | Background SMART check interval. A failing result raises an admin warning (minimum 60000).                    |
| `UPLOADS_HOST_PATH`                           | empty                            | Docker-only host directory bind-mounted at `/data/uploads`; empty uses the `kuva-uploads` named volume.       |
| `MAX_FILE_SIZE`                               | `26214400` (25 MiB)              | Per-file upload limit. Keep proxy body limits at least as large.                                              |
| `STRIP_METADATA`                              | `true`                           | Re-encodes non-animated images to remove EXIF/GPS.                                                            |
| `CLAMAV_ENABLED`                              | `true` in Compose, `false` local | Scan images and files with clamd; flagged uploads are quarantined and never published.                        |
| `CLAMAV_HOST` / `CLAMAV_PORT`                 | `clamav` / `3310`                | clamd address. Compose uses the bundled `clamav` service; host installs usually use `127.0.0.1`.              |
| `CLAMAV_TIMEOUT_MS`                           | `30000`                          | Scan timeout. A timeout or connection failure rejects the upload instead of storing it unscanned.             |
| `FRESHCLAM_CHECKS`                            | `24`                             | Signature update checks per day in the bundled ClamAV container (24 = hourly).                                |
| `DEFAULT_QUOTA_BYTES`                         | `5368709120` (5 GiB)             | Quota assigned to new users.                                                                                  |
| `SESSION_TTL_DAYS`                            | `30`                             | Session lifetime.                                                                                             |
| `UPLOAD_RATE_LIMIT` / `UPLOAD_RATE_WINDOW_MS` | `30` / `60000`                   | Per-user upload limit.                                                                                        |
| `LOGIN_RATE_LIMIT`                            | `10`                             | Failed sign-ins per IP+username per five minutes.                                                             |
| `INVITATION_RATE_LIMIT`                       | `10`                             | Invitation-code checks per IP per five minutes.                                                               |
| `EXPIRED_CLEANUP_INTERVAL_MS`                 | `60000`                          | How often the cleanup worker sweeps expired uploads.                                                          |
| `EXPIRED_CLEANUP_BATCH_SIZE`                  | `100`                            | Expired uploads removed per database batch (1–1000).                                                          |
| `PROCESSING_STALE_MINUTES`                    | `30`                             | Age after which an interrupted `processing` upload is marked failed and its reservation is released (5–1440). |
| `UPLOAD_RECONCILE_INTERVAL_MS`                | `60000`                          | How often the API repairs upload counts and lifecycle history and replays recent snapshots (minimum 10000).   |
| `UPLOAD_TOMBSTONE_TTL_MINUTES`                | `1440`                           | How long a permanent-deletion tombstone can be replayed before cleanup removes it (5–10080).                  |
| `UPLOAD_TOMBSTONE_MAX_ROWS`                   | `10000`                          | Tombstone row cap enforced by cleanup; acknowledged markers are trimmed before pending ones.                  |
| `INSTANCE_ID`                                 | random                           | Stable unique id per API replica for NOTIFY de-duplication.                                                   |
| `NOTIFY_CHANNEL`                              | `kuva_events`                    | PostgreSQL channel for cross-instance realtime.                                                               |

`NODE_ENV=production` makes `SESSION_SECRET` mandatory and prevents the development fallback. Cookies become `Secure` when the effective public origin uses `https://`.

Permanent deletion writes a tombstone and a filesystem-deletion row atomically with the upload row removal. API replicas claim tombstones with a five-minute lease before publishing the delete event, so duplicate delivery is safe and a crashed replica does not strand the marker. The cleanup worker owns expiry, row-cap trimming and durable filesystem retries; the API reconciler does not delete tombstones. A failed unlink retries with backoff rather than being acknowledged, and the admin system page reports pending tombstones, the oldest pending timestamp and queued file cleanups.

Kuva accepts every file type. Recognised PNG, JPEG, GIF, WebP, AVIF and SVG images are validated and get thumbnails; every other file is stored and shared as a regular download.

### Virus scanning (ClamAV)

The bundled Compose stack starts ClamAV and enables scanning by default. The API waits for the scanner's health check, and images and files are streamed to clamd before storage. A flagged upload is kept as a `quarantined` row for the owner and admin activity, its storage is refunded, and it is never served at a public link; admins receive a live notification and an audit event. If clamd is enabled but unreachable or times out, the upload fails with a service error rather than being stored unscanned.

The `clamav` service downloads signature databases on first start, so the first boot can take a couple of minutes. The image runs `freshclam` alongside `clamd`, checks for updates hourly by default, and clamd reloads the updated databases automatically. Signature data is kept in the `kuva-clamav` volume across restarts. Set `FRESHCLAM_CHECKS` to change the daily check count. Public image and file pages show whether the stored file was scanned. Existing uploads and files stored while scanning was disabled show that they could not be checked for malicious content.

To disable scanning in Compose, set `CLAMAV_ENABLED=false` in `.env` and restart the API. For a local Bun development server, start the optional scanner container and point the API at it:

```bash
docker compose -f docker-compose.dev.yml --profile clamav up -d clamav
# .env
CLAMAV_ENABLED=true
CLAMAV_HOST=127.0.0.1
bun run dev
```

### Share analytics

Share owners see lifetime views, downloads, unique visitors, last access and the last referrer hostname in **Manage share**. Visitors are counted with a salted HMAC fingerprint of the request address and user agent; raw IP addresses and full referrer URLs are never stored. Analytics are on by default and can be turned off in **Admin → Instance → Privacy**. Turning them off also deletes the visitor-level analytics already collected.

Behind another reverse proxy, forward the real client address so unique visitors and rate limits see distinct clients. The bundled Compose web service already reads `X-Forwarded-For` with `ADDRESS_HEADER=X-Forwarded-For` and `XFF_DEPTH=1`; set the equivalent in your own deployment, counting only trusted proxies in `XFF_DEPTH`.

At startup the API logs a SMART preflight result. It checks whether `smartctl` is available (with `diskutil` as the macOS fallback) and whether the uploads block device is a readable block device. A failed check is logged as a warning and does not prevent the API from starting; scheduled SMART checks report `unavailable` until the host is configured.

For Docker, the API image includes `smartmontools`, but the uploads block device must be exposed to the container and readable by its `bun` user. Add a local `docker-compose.override.yml`:

```yaml
services:
  api:
    devices:
      - ${SMART_DEVICE:-/dev/sda}:${SMART_DEVICE:-/dev/sda}
    group_add:
      - '${SMART_DEVICE_GID:-6}'
```

Set `SMART_DEVICE` in `.env` to the host device behind the uploads directory (for example `/dev/sda`). The override also accepts `SMART_DEVICE_GID`; it defaults to `6`, the `disk` group on Debian and Ubuntu. Check the device and group with `lsblk` and `ls -l /dev/sda`. `docker compose up -d --build` merges `docker-compose.override.yml` automatically.

If `smartctl` reports `Probable ATA device behind a SAT layer`, set `SMART_DEVICE_TYPE=scsi` (or the type reported by `smartctl --scan`). The API falls back to a health-only `smartctl -H` query when the full `-a` query does not return a health result.

### First-run and users

Kuva is invitation-only after setup:

1. The first visit to `/setup` creates the administrator and optionally sets the public origin.
2. In **Admin → Invitation codes**, the admin creates a single-use code and chooses how long it stays valid (1 hour to 30 days).
3. The recipient opens `/register`, verifies the code, and creates their own account.
4. Admins can still create a user directly from **Admin → Create user** with a temporary password; the user must replace it after signing in.

Invitation codes are stored only as SHA-256 hashes in DragonflyDB. Each one is single-use, is claimed atomically during registration, and disappears when its TTL expires or an admin revokes it. Codes are shown in full only once, when they are created. New and revoked codes appear live in every open admin session. The optional `bun run seed` exists for automated provisioning; it refuses to run if any user exists.

---

## Reverse proxy

The bundled Caddy service already provides the one-origin layout: it publishes `APP_PORT` and routes `/api` (including WebSocket upgrades), `/t`, `/og-card.png`, upload raw paths and folder raw/thumbnail paths to the API, while share and folder pages plus everything else go to the web app. Set `BASE_URL` to the public HTTPS origin, or set the public origin in first-run setup/Admin → Instance → Network.

For a public domain, put a TLS-terminating proxy in front of the bundled Caddy and bind Caddy to loopback:

```dotenv
BASE_URL=https://kuva.example.com
WEB_ORIGIN=https://kuva.example.com
PUBLIC_API_URL=
APP_PORT=127.0.0.1:3001
```

The outer proxy forwards all paths to `http://127.0.0.1:3001`; do not split `/api` from `/` there unless you replace Caddy. The bundled Caddyfile already handles the API path split and WebSocket upgrades. The examples below assume the proxy runs on the Docker host. If it runs in a container on the same Compose network, target `caddy:80` instead. If it runs on another machine, bind `APP_PORT` to a private interface and firewall that port to the proxy host.

The body limit must be at least `MAX_FILE_SIZE`. The examples use 30 MB, matching the bundled Caddyfile's limit for the default 25 MiB upload size; raise them together.

Kuva's SvelteKit web app sends a `Link` response header listing the JavaScript and CSS chunks for the requested page. The largest app routes (`/upload` and `/files`) currently produce a header of roughly 4–5 KB. If the outer proxy's upstream response-header buffer is smaller, those routes return `502 Bad Gateway` while shorter pages still work. Set Nginx's `proxy_buffer_size` to at least 16 KB, keep Apache's `responsefieldsize` at 16 KB or more, and leave Caddy's `max_response_header` at its 10 MiB default.

### Nginx

Put the `map` block in the `http` context (for example, in `nginx.conf` or a file included from it), then add the server blocks:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    server_name kuva.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name kuva.example.com;

    ssl_certificate     /etc/letsencrypt/live/kuva.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/kuva.example.com/privkey.pem;

    client_max_body_size 30m;

    location / {
        # Kuva's largest preload headers are ~5 KB; Nginx defaults to 4 KB.
        proxy_buffer_size 16k;

        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;

        proxy_request_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

On Nginx 1.25.1 or newer, use `listen 443 ssl;` with `http2 on;` instead of `listen 443 ssl http2;`.

### Caddy

Caddy obtains and renews TLS certificates automatically. Its `reverse_proxy` directive handles WebSocket upgrades and sets the `Host`, `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host` headers:

```caddyfile
kuva.example.com {
    request_body {
        max_size 30MB
    }

    # The default max_response_header is 10 MiB, well above Kuva's ~5 KB
    # preload headers; no buffer override is needed.
    reverse_proxy 127.0.0.1:3001
}
```

### Apache

Enable the proxy, WebSocket, TLS and header modules. On Debian or Ubuntu:

```bash
a2enmod proxy proxy_http proxy_wstunnel ssl headers
systemctl reload apache2
```

```apache
<VirtualHost *:80>
    ServerName kuva.example.com
    Redirect permanent / https://kuva.example.com/
</VirtualHost>

<VirtualHost *:443>
    ServerName kuva.example.com

    SSLEngine on
    SSLCertificateFile    /etc/letsencrypt/live/kuva.example.com/fullchain.pem
    SSLCertificateKeyFile /etc/letsencrypt/live/kuva.example.com/privkey.pem

    ProxyRequests Off
    ProxyPreserveHost On
    ProxyTimeout 3600
    RequestHeader set X-Forwarded-Proto "https"

    # 30 MiB; keep at least MAX_FILE_SIZE.
    LimitRequestBody 31457280

    # Keep the WebSocket route before the HTTP catch-all.
    ProxyPassMatch ^/api/ws$ ws://127.0.0.1:3001/api/ws

    # Kuva's largest preload headers are ~5 KB; raise the default 8 KB
    # response-header buffer for headroom.
    ProxyPass        / http://127.0.0.1:3001/ responsefieldsize=16384
    ProxyPassReverse / http://127.0.0.1:3001/
</VirtualHost>
```

`responsefieldsize` requires Apache HTTP Server 2.4.34 or newer.

If you replace Caddy entirely, route `/api` (including `/api/ws`), `/t`, `/og-card.png`, `/i/<id>/raw`, `/f/<id>/raw`, `/p/<id>/raw` and `/d/<id>/raw|thumb/<uploadId>` to the API. Route the `/i`, `/f`, `/p`, `/l` and `/d` pages, plus everything else, to the web app, and leave `PUBLIC_API_URL` empty.

---

## Backups and restore

Back up **both** the database and upload storage; one without the other leaves broken uploads or orphan files. Uploads live in `/data/uploads` inside the API container, backed by the `kuva-uploads` volume by default or by `UPLOADS_HOST_PATH` when set.

```bash
mkdir -p backups

# Database (custom format)
docker compose exec -T postgres pg_dump \
  -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc \
  > "backups/kuva-$(date +%F).dump"

# Uploaded originals + thumbnails
docker compose cp api:/data/uploads "./backups/uploads-$(date +%F)"
```

When `UPLOADS_HOST_PATH` is set, you can back up that host directory directly; the `docker compose cp` command still works because `/data/uploads` is the bind mount. For a fully consistent snapshot, put the stack in maintenance mode (or stop `api`, `web` and `cleanup`) while copying. Uploads and DB rows are written together, but a backup taken mid-upload can contain a row whose file is absent.

Restore:

```bash
docker compose stop web api cleanup
docker compose up -d postgres

# Recreate an empty database if needed, then:
docker compose exec -T postgres pg_restore \
  -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists \
  < backups/kuva-2026-01-01.dump

# Restore files into the volume via the API container (it is stopped; use a helper)
docker compose cp ./backups/uploads-2026-01-01/. api:/data/uploads/
docker compose start api web cleanup
```

Volume names are prefixed by the compose project (`kuva_kuva-postgres`, `kuva_kuva-uploads`, `kuva_kuva-dragonfly`). If you copy volumes directly, use `docker volume inspect` rather than assuming names. Invitation codes are short-lived, so the Dragonfly volume is not part of the normal backup path.

Test restores on a staging stack. A backup you have not restored is only a hope.

---

## Troubleshooting

| Symptom                                       | Check                                                                                                                                                                                                                   |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Uploads or folder files 404                   | Confirm `/api`, `/t`, `/og-card.png`, upload raw paths and folder raw/thumbnail paths reach the API, and that share and folder pages reach the web app. The bundled Caddyfile does this; custom proxies must mirror it. |
| WebSocket immediately disconnects             | Proxy must forward `Upgrade`/`Connection`, allow `/api/ws`, and use a long read timeout. Origin must match the public URL or `WEB_ORIGIN`.                                                                              |
| Login succeeds but next request is signed out | Use one public origin, matching Admin → Instance → Network or `BASE_URL`/`WEB_ORIGIN`, and leave `PUBLIC_API_URL` empty. Splitting origins breaks cookies and WebSockets.                                               |
| `http://localhost:3001` is dead               | Run `bun run dev`, which serves the web app on `:3001`; or start the Docker stack and open `APP_PORT` (default `3001`).                                                                                                 |
| `413` on uploads                              | Raise both `MAX_FILE_SIZE` and the proxy's body limit, then restart the stack.                                                                                                                                          |
| `502` on `/upload` or `/files`                | Raise the outer proxy's upstream response-header buffer; see [Reverse proxy](#reverse-proxy). Nginx defaults to 4 KB and needs at least 16 KB for Kuva's preload headers.                                               |
| Migrations fail                               | API container must include `apps/api/drizzle/meta/_journal.json`; run `bun run db:migrate` locally to inspect.                                                                                                          |
| Tests fail with missing `TEST_DATABASE_URL`   | Add it to `.env`; start `docker-compose.dev.yml`; ensure `kuva_test` exists.                                                                                                                                            |
| Port 5432 in use locally                      | Change `POSTGRES_PORT` and both database URLs to another port (for example `55432`).                                                                                                                                    |
| Real links point at localhost in production   | Set the public origin in Admin → Instance → Network or `BASE_URL`; links are generated at request time.                                                                                                                 |
| Expired files still use storage               | Check that the `cleanup` service is running; the API only hides expired shares until the worker deletes them.                                                                                                           |
| Invitations fail to load or register          | Check that DragonflyDB is running (`docker compose ps dragonfly`) and that `REDIS_URL` matches; dev compose exposes it on `DRAGONFLY_PORT`.                                                                             |

---

Built with Bun, Elysia, SvelteKit, Tailwind, Drizzle, PostgreSQL and DragonflyDB. Self-hosted by design.
