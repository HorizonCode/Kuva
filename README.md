<p align="center">
  <img src="apps/web/static/favicon.svg" width="88" alt="Kuva logo" />
</p>

<h1 align="center">Kuva</h1>

<p align="center">
  <strong>A quiet home for everything you share.</strong><br />
  Self-hosted image, file, text and link hosting with folders for ShareX, XerahS and small teams.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/self-hosting.md">Self-hosting</a> ·
  <a href="docs/api.md">API</a> ·
  <a href="docs/development.md">Development</a>
</p>

![Kuva landing page](docs/assets/landing.png)

Kuva turns an upload into a share link. Send an image, a file, a text paste or a URL from ShareX, XerahS, the web app or the API. Kuva stores it on your machine and gives you a link you can share. Organise uploads into nested folders, star the ones you use often, and recover removed files from Trash. Accounts, quotas, API keys, invitations and instance branding live in the admin panel. Any upload can be password-protected, made one-time, capped or given an expiry; folder links support passwords and expiry too.

The stack is a single Docker Compose deployment: Caddy, SvelteKit, Elysia, PostgreSQL, DragonflyDB, ClamAV and a cleanup worker. There is no hosted service, third-party captcha, analytics or external storage in the default setup.

## What it does

- **ShareX and XerahS:** generate a prefilled `.sxcu` uploader for images, files, text or URL share links.
- **Files and folders:** nested folders with breadcrumbs, favorites for files and folders, and a file Trash with restore and permanent deletion. Selected files can be copied as links, moved, trashed or switched between public and private in bulk.
- **Images, files, text, links:** image validation and metadata stripping, SVG previews, downloadable files, escaped text pastes and previewed URL share links.
- **Share controls:** AES-256-GCM password protection, one-time reads, scheduled expiry, lifetime download caps and preview-free download/redirect links for uploads. Uploads and folder links can be made public or private after creation; folder links also support passwords and expiry. A private link stays previewable by its signed-in owner while everyone else gets a 404.
- **View counts:** public page views are counted for images, files, pastes and links.
- **Accounts and roles:** invitation-only registration, per-user file libraries and quotas, hashed API keys and admin user management.
- **Virus scanning:** images and files are scanned by the bundled ClamAV container by default, with freshclam updating signatures automatically; flagged uploads are quarantined, and public pages show the scan result.
- **Live updates:** authenticated WebSockets keep files, quotas and admin views in sync.
- **One origin:** Caddy serves the app, API, public links and WebSockets on one port.
- **Local-first:** PostgreSQL, DragonflyDB and uploads stay on the host.
- **Guided install:** checks prerequisites, generates secrets, builds, starts and health-checks the stack, with in-place updates and a safe uninstall.

## Quick start

You need Docker with Compose v2, `git`, `curl` and Node.js 20.17+ (with npm) on Linux, macOS or WSL. Clone the repository with an account that has access, then run the installer:

```bash
git clone https://github.com/HorizonCode/Kuva.git
cd Kuva
./install.sh
```

`install.sh` bootstraps a Node.js installer with Inquirer prompts. For a new install it offers to use the checkout you are in, writes a `.env`, builds the images and waits for the API. Press Enter through the prompts to keep the defaults: port `3001` and public URL `http://localhost:3001`. Use `--files-dir /path` to store uploads in a host directory instead of the Docker-managed volume; the interactive installer asks for this location as its own step, with a folder browser and a manual path option, and checks the chosen folder for write access and free space. If a previous `kuva-postgres` volume is preserved, the installer keeps its data and aligns the database password with the new `.env`.

The repository is currently private, so the raw bootstrap URL is not anonymously accessible. Once it is public, the one-line install is:

```bash
curl -fsSL https://raw.githubusercontent.com/HorizonCode/Kuva/main/install.sh | bash
```

The bootstrap reopens the terminal for prompts when the script is piped. For an unattended remote install:

```bash
curl -fsSL https://raw.githubusercontent.com/HorizonCode/Kuva/main/install.sh | \
  bash -s -- --yes --url https://kuva.example.com
```

For an unattended install:

```bash
./install.sh --yes --url https://kuva.example.com
```

To update an existing installation in place:

```bash
./install.sh --update
```

The update preserves `.env` and the data volumes, rebuilds and restarts the stack, and verifies health. Add `--yes` for an unattended update.

To remove Kuva's containers and network while keeping `.env` and the data volumes by default:

```bash
./install.sh --uninstall
```

An interactive uninstall then asks whether to delete the PostgreSQL database and Dragonfly data. Choosing no, the default, preserves every volume. Choosing yes removes only those two volumes; `.env`, uploaded files and Caddy data are kept. Add `--purge` to delete all data volumes and `.env` as well. Host upload directories (`--files-dir`), the source checkout and the Docker images are never deleted. `--yes` is required without a terminal; an unattended uninstall keeps data unless `--purge` is also given.

Open `http://localhost:3001` (or your public URL) and create the administrator at `/setup`. The OpenAPI UI is at `/api/docs`.

### Manual Docker setup

```bash
cp .env.example .env
$EDITOR .env
docker compose up -d --build
```

Set `POSTGRES_PASSWORD` and `SESSION_SECRET` before starting. Generate a session secret with `openssl rand -base64 48`. Keep `BASE_URL` and `WEB_ORIGIN` on the same origin. You can set the public origin during setup or later in **Admin → Instance → Network**; leave it blank to keep the environment fallback.

> **Scope:** Kuva is built for one Docker Compose deployment with local disk storage. There is no S3 backend or hosted offering. Back up the database and upload storage before upgrading.

## ShareX and XerahS

1. Sign in and open **Settings → Uploaders**.
2. Choose ShareX or XerahS, then images, files, text or URL share links.
3. Generate and download the `.sxcu` file. It contains a dedicated API key.
4. Import the file. The next upload appears in **Files** and puts a Kuva link on your clipboard.

The [API guide](docs/api.md) has the endpoint tables for uploads, folders and trash, raw `curl` examples and the protected/one-time share headers.

## Configuration

`.env.example` documents every setting. The ones most installs touch:

| Variable              | Default                 | Notes                                                  |
| --------------------- | ----------------------- | ------------------------------------------------------ |
| `BASE_URL`            | `http://localhost:3001` | Fallback public origin for links and Open Graph tags.  |
| `WEB_ORIGIN`          | `http://localhost:3001` | Fallback CORS/WebSocket origin. The admin URL wins.    |
| `APP_PORT`            | `3001`                  | The one port published by Caddy.                       |
| `MAX_FILE_SIZE`       | `26214400` (25 MiB)     | Per-file limit. Keep the proxy limit at least as high. |
| `DEFAULT_QUOTA_BYTES` | `5368709120` (5 GiB)    | Quota for new users.                                   |
| `SESSION_SECRET`      | required in production  | Signs session and API-key hashes.                      |

For TLS, reverse proxies, backups, updates and troubleshooting, see [self-hosting](docs/self-hosting.md).

## Documentation

- [Self-hosting](docs/self-hosting.md): installer, Docker, configuration, TLS, backups, updates and troubleshooting.
- [API and integrations](docs/api.md): ShareX/XerahS, upload and folder endpoints, favorites, trash and protected shares.
- [Development](docs/development.md): local setup, tests, architecture and security notes.
- [`.env.example`](.env.example): configuration reference.

## Development

```bash
bun install
docker compose -f docker-compose.dev.yml up -d
cp .env.example .env
bun run db:migrate
bun run dev
```

To recreate the local Postgres and Dragonfly data, apply migrations and restart the app, run `bun run dev:reset`. It stops the dev server started by `bun run dev`; uploaded files on disk are left untouched.

The web app and API are at `http://localhost:3001`; Vite proxies API and WebSocket traffic internally. Run `bun test` for the integration suite, and `bun run check`, `bun run lint`, `bun run format:check` and `bun run build` before opening a pull request. See [development](docs/development.md) for the test setup, project layout, realtime design and security model.

## Security

Kuva hashes passwords with Argon2id, stores session and API-key secrets as hashes, scopes every file and folder operation to its owner, strips image metadata by default, validates image bytes, and serves arbitrary files as downloads. Password-protected uploads are encrypted at rest; one-time shares are claimed atomically. Public upload and folder links are capabilities: anyone with the link can open them unless a password, expiry or private setting restricts it.

The detailed threat model is in [development](docs/development.md#security-model). Report security issues through GitHub's private security advisory form, not a public issue.

## License

Kuva is free software licensed under the [GNU General Public License version 3.0](LICENSE) (`GPL-3.0-only`).
