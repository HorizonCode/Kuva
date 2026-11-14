# API and integrations

A running instance exposes its OpenAPI UI at `/api/docs`. The examples below use `http://localhost:3001`; substitute the public origin from **Admin → Instance → Network** (or `BASE_URL`) when testing a real deployment. Every authenticated upload or folder endpoint accepts either an `X-API-Key` header with the required scope or a signed-in session cookie.

## ShareX and XerahS setup

Kuva generates standard `.sxcu` custom uploaders. Both ShareX (Windows) and
[XerahS](https://github.com/ShareX/XerahS) (Windows, macOS and Linux) can import
the same file. Choosing XerahS in Kuva generates a config that tags its uploads as
`xerahs`; choosing ShareX tags them as `sharex`.

1. Sign in and open **Settings → Uploaders**.
2. Choose **ShareX** or **XerahS**, then pick a destination: **Images**, **Files**, **Text** or **Links**.
3. Choose **Generate … config**. Kuva creates a dedicated API key and a prefilled custom uploader.
4. **Download .sxcu** (or copy the config). The file contains your API key; treat it like a password.
5. Double-click the file to import it into ShareX or XerahS, then upload as usual. The Kuva URL is copied to your clipboard automatically.
6. ShareX uploads are tagged `sharex`; XerahS uploads are tagged `xerahs` in **Files**.

Each destination maps to a native desktop uploader:

| Kuva type | Destination type    | Endpoint           | Request                                                     |
| --------- | ------------------- | ------------------ | ----------------------------------------------------------- |
| Images    | `ImageUploader`     | `/api/upload`      | Multipart, file field `file`                                |
| Files     | `FileUploader`      | `/api/upload/file` | Multipart, file field `file`                                |
| Text      | `TextUploader`      | `/api/upload/text` | URL-encoded, `text={input}`                                 |
| Links     | `URLSharingService` | `/api/share`       | URL-encoded, `url={input}`; returns the share page as `url` |

All configs send `X-API-Key: <your key>` and `X-Kuva-Source: sharex` or `xerahs`, and map `{json:url}`, `{json:thumbnailUrl}` (images), `{json:deletionUrl}` and `{json:message}`. Deletion URLs are GET links, so they also work from a desktop client's history.

If a key leaks, revoke it under **Settings → API keys** and generate a new uploader config.

### Raw API usage

Every upload endpoint accepts an API key in `X-API-Key` (or a signed-in session cookie) and returns the same envelope.

```bash
# Image (magic-byte validated)
curl -X POST "http://localhost:3001/api/upload" \
  -H "X-API-Key: kuva_your_key_here" -H "X-Kuva-Source: api" \
  -F "file=@screenshot.png"

# Any file
curl -X POST "http://localhost:3001/api/upload/file" \
  -H "X-API-Key: kuva_your_key_here" -H "X-Kuva-Source: api" \
  -F "file=@archive.zip"

# Text paste (raw body, JSON {text}, or form field text)
curl -X POST "http://localhost:3001/api/upload/text" \
  -H "X-API-Key: kuva_your_key_here" -H "X-Kuva-Source: api" \
  -H "Content-Type: text/plain" --data-binary 'hello from curl'

# URL share link
curl -X POST "http://localhost:3001/api/share" \
  -H "X-API-Key: kuva_your_key_here" -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/a/long/link"}'

# Password-protected, one-time image (works on every upload endpoint)
curl -X POST "http://localhost:3001/api/upload" \
  -H "X-API-Key: kuva_your_key_here" \
  -H "X-Kuva-Share-Password: correct horse battery" \
  -H "X-Kuva-Delete-On-Read: 1" \
  -H "X-Kuva-Expires-At: 2027-01-01T00:00:00Z" \
  -F "file=@screenshot.png"
```

Example response:

```json
{
	"upload": {
		"id": "0190…",
		"shortId": "a7Kp2mQ",
		"kind": "image",
		"name": "screenshot.png",
		"status": "ready",
		"url": "http://localhost:3001/i/a7Kp2mQ",
		"rawUrl": "http://localhost:3001/i/a7Kp2mQ",
		"pageUrl": "http://localhost:3001/i/a7Kp2mQ",
		"thumbnailUrl": "http://localhost:3001/t/a7Kp2mQ"
	},
	"url": "http://localhost:3001/i/a7Kp2mQ",
	"thumbnailUrl": "http://localhost:3001/t/a7Kp2mQ",
	"deletionUrl": "http://localhost:3001/api/upload/0190…?token=…",
	"deleteToken": "…"
}
```

The flat `url` and `thumbnailUrl` fields mirror the nested upload values so ShareX and XerahS `.sxcu` files can use the standard `{json:url}` and `{json:thumbnailUrl}` mappings.

`/i/:shortId`, `/f/:shortId`, `/p/:shortId` and `/l/:shortId` share pages plus `/d/:shortId` folder pages are server-rendered by the SvelteKit web app. Share pages fetch `GET /api/shares/:shortId`; folder pages fetch `GET /api/public/folders/:shortId` and support `?folder=<id>` for descendants. Both use the app's own viewer, password form, processing states and Open Graph metadata. `/i/:shortId/raw` and `/t/:shortId` serve an upload's original/thumbnail; `/f/:shortId/raw` downloads with `Content-Disposition: attachment`; `/p/:shortId/raw` serves the paste text; `/d/:shortId/raw/:uploadId` and `/d/:shortId/thumb/:uploadId` serve files inside a shared folder. URL uploads return `/l/:shortId` share pages. When previews are disabled, these four share page URLs redirect instead: images, files and pastes to their raw download, and links to the destination.

### Protected, one-time, capped and preview-free shares

Add five optional headers to any upload request:

| Header                  | Value              | Effect                                                                                                                                               |
| ----------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `X-Kuva-Share-Password` | 8–200 characters   | Encrypts the content at rest with AES-256-GCM. The key is derived from the password with scrypt; only an Argon2id hash and a random salt are stored. |
| `X-Kuva-Delete-On-Read` | `1` or `true`      | Deletes the upload the first time its content is served. A second request returns `404`.                                                             |
| `X-Kuva-Expires-At`     | ISO 8601 date-time | Stops serving the share at that instant; every public route returns `404` afterwards.                                                                |
| `X-Kuva-Max-Downloads`  | 1–1,000,000        | Lifetime cap on raw file, image and paste deliveries. Once reached, every public route returns `404` until the cap is raised or cleared.             |
| `X-Kuva-No-Preview`     | `1` or `true`      | Bypasses the public share page: image, file and paste URLs redirect to their raw download, and a link URL redirects to its destination.              |

Protected files, images, pastes and link destinations are encrypted before they are written. The password itself is never stored, and protected payloads never appear in the upload DTO (`textPreview` and `targetUrl` are `null`). Protected and one-time images have no thumbnail (`thumbnailUrl: null`) and `/t/:shortId` returns `404`, so previews cannot leak or consume them.

Set `X-Kuva-Expires-At` to an ISO 8601 date-time in the future to stop serving the share after that instant. Every public route — image, thumbnail, file, paste, share page and unlock form — returns `404` once expired. A dedicated cleanup container then removes the row, its stored files and its quota usage; until that sweep runs, the upload stays in the owner's file library marked as expired.

Requesting protected content without a valid unlock cookie returns `401`. Opening the share page (`/i`, `/f`, `/p` or `/l`) shows a password form; a successful `POST /api/shares/:shortId/unlock` sets an HttpOnly, `SameSite=Lax` cookie bound to that share for 30 minutes and redirects back. Subsequent raw requests decrypt with the key carried inside that encrypted cookie. API clients can post the form directly with `password` and an optional same-origin `next` path.

### Manage an existing upload and its share

`PATCH /api/uploads/:id` accepts any combination of the following JSON fields. Owners and administrators can call it with a session or an API key that has the `upload` scope.

| Field                  | Value                      | Effect                                                                                                             |
| ---------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `name`                 | 1–180 characters           | Renames the upload.                                                                                                |
| `favorite`             | `true` or `false`          | Adds the upload to or removes it from Favorites.                                                                   |
| `tags`                 | Up to 12 strings, 24 chars | Replaces the upload's tags.                                                                                        |
| `shareDisabled`        | `true` or `false`          | Takes the public link offline or brings it back. Other people get `404`; the signed-in owner can still preview it. |
| `previewDisabled`      | `true` or `false`          | Skips the public preview page and opens the share as a download or redirect.                                       |
| `expiresAt`            | ISO 8601 or `null`         | Sets, changes or clears the expiry. A new expiry must be in the future.                                            |
| `sharePassword`        | 8–200 characters or `null` | Sets a password on an unprotected share, rotates it, or removes it with `null`.                                    |
| `currentSharePassword` | 0–200 characters           | Required when changing or removing the password of a protected share.                                              |
| `maxDownloads`         | 1–1,000,000 or `null`      | Sets or clears the lifetime download cap. It must be greater than the downloads already used.                      |

Password changes decrypt the stored content with the current key and re-encrypt it with the new one. Existing unlock cookies stop working after a password change because the token is bound to the password salt. Removing a password makes the content public again and regenerates an image thumbnail when one can be produced.

One-time content is consumed by the read that reveals it: a raw image request, a file download, a paste page/raw request, or a URL share page. The public image page embeds the raw image, so opening it in a browser counts as the read; link-preview crawlers receive the branded fallback card instead, so a Discord or Slack unfurl does not consume the share. Consumption is atomic: concurrent requests race for the same row and only one receives the content.

`GET /api/shares/:shortId` and the public viewer count one view for images, files, pastes and links when the content is served. Locked shares, processing uploads, one-time previews and one-time reads are not counted. View totals are batched, shown on every file row and public share page, and delivered live over `upload.views`.

Downloads are counted separately from views on raw content deliveries. A share with `maxDownloads` set stops serving at the cap; the row and its files remain until the owner deletes the upload. Raise the cap or set `maxDownloads` to `null` to reopen the link. One-time shares are still deleted on their first read.

Set `previewDisabled` (or send `X-Kuva-No-Preview`) to skip the public share page. Images, files and pastes redirect to their raw download, while link shares redirect to their destination. Password-protected shares still show the unlock form first, and link-preview crawlers still receive the one-time fallback card rather than consuming a one-time share.

`GET /api/upload/:id?token=…` deletes without a session (the desktop clients' deletion URL format); signed-in owners can use `DELETE /api/uploads/:id` or bulk-delete `POST /api/uploads/bulk-delete`.

## Files, folders and trash

These endpoints use the same API key or session authentication as uploads. API keys need the `read`, `upload` or `delete` scope shown by the operation.

| Method   | Path                         | Purpose                                                                                     | Scope    |
| -------- | ---------------------------- | ------------------------------------------------------------------------------------------- | -------- |
| `GET`    | `/api/uploads`               | List uploads. Supports `search`, `kind`, `tag`, `trash`, `limit` and `offset`.              | `read`   |
| `GET`    | `/api/uploads/tags`          | List the tags used by the account.                                                          | `read`   |
| `GET`    | `/api/uploads/:id`           | Read one upload, including a trashed one.                                                   | `read`   |
| `GET`    | `/api/uploads/:id/preview`   | Preview a trashed text, image or file; add `?thumb=1` for an image thumbnail.               | `read`   |
| `DELETE` | `/api/uploads/:id`           | Move an upload to Trash.                                                                    | `delete` |
| `GET`    | `/api/folders`               | List all folders with their share settings.                                                 | `read`   |
| `GET`    | `/api/folders/contents`      | List one folder's child folders and uploads plus breadcrumbs. Omit `folderId` for the root. | `read`   |
| `GET`    | `/api/favorites`             | List favorite folders and uploads.                                                          | `read`   |
| `POST`   | `/api/folders`               | Create a folder from `{ name, parentId? }`.                                                 | `upload` |
| `PATCH`  | `/api/folders/:id`           | Rename or move a folder, or change `favorite`.                                              | `upload` |
| `DELETE` | `/api/folders/:id`           | Delete a folder and move its uploads to Trash.                                              | `delete` |
| `POST`   | `/api/uploads/bulk-move`     | Move up to 200 uploads with `{ ids, folderId }`; `folderId: null` moves them to the root.   | `upload` |
| `POST`   | `/api/uploads/bulk-share`    | Set `shareDisabled`, `previewDisabled` or `expiresAt` on up to 100 uploads.                 | `upload` |
| `POST`   | `/api/uploads/bulk-delete`   | Move up to 100 uploads to Trash.                                                            | `delete` |
| `DELETE` | `/api/uploads/trash`         | Permanently delete everything in Trash.                                                     | `delete` |
| `POST`   | `/api/uploads/:id/restore`   | Restore an upload from Trash.                                                               | `upload` |
| `DELETE` | `/api/uploads/:id/permanent` | Permanently delete one trashed upload.                                                      | `delete` |

Uploads created with any upload endpoint can be placed directly in a folder by sending `X-Kuva-Folder-Id: <folder-id>`. Folder names are limited to 180 characters and must be unique within the same parent.

`PATCH /api/folders/:id/share` manages a folder's public link. It accepts `enabled`, `password` (8–200 characters or `null`), `currentSharePassword` when changing an existing password, and `expiresAt` (ISO 8601 or `null`). New folders have their share link enabled by default; set `enabled: false` to make it private. As with uploads, the signed-in owner can still preview a private folder.

### Public folder links

- `GET /api/public/folders/:shortId` returns the shared root folder. Add `?folder=<id>` to browse a descendant; the response includes `breadcrumbs`, `folders`, `files`, `locked`, `passwordProtected`, `private` and `expiresAt`.
- `POST /api/public/folders/:shortId/unlock` accepts a form-encoded `password` and sets the folder unlock cookie before redirecting to `/d/:shortId`.
- `GET /d/:shortId/raw/:uploadId` downloads an upload from the shared folder.
- `GET /d/:shortId/thumb/:uploadId` returns an image thumbnail from the shared folder.

Folder links only include uploads that are themselves public: uploads with a password, an expiry, one-time reads or a private link are omitted. Links open their destination.

---
