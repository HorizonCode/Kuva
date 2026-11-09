# API and integrations

A running instance exposes its OpenAPI UI at `/api/docs`. The examples below use `http://localhost:3001`; substitute the public origin from **Admin → Instance → Network** (or `BASE_URL`) when testing a real deployment. Every upload endpoint accepts either an `X-API-Key` header or a signed-in session cookie.

## ShareX and XerahS setup

Kuva generates standard `.sxcu` custom uploaders. Both ShareX (Windows) and
[XerahS](https://github.com/ShareX/XerahS) (Windows, macOS and Linux) can import
the same file. Choosing XerahS in Kuva generates a config that tags its uploads as
`xerahs`; choosing ShareX tags them as `sharex`.

1. Sign in and open **Settings → Uploaders**.
2. Choose **ShareX** or **XerahS**, then pick a destination: **Images**, **Files**, **Text**, **Shortener** or **URL sharing**.
3. Choose **Generate … config**. Kuva creates a dedicated API key and a prefilled custom uploader.
4. **Download .sxcu** (or copy the config). The file contains your API key; treat it like a password.
5. Double-click the file to import it into ShareX or XerahS, then upload as usual. The Kuva URL is copied to your clipboard automatically.
6. ShareX uploads are tagged `sharex`; XerahS uploads are tagged `xerahs` in the gallery.

Each destination maps to a native desktop uploader:

| Kuva type | Destination type    | Endpoint           | Request                                                     |
| --------- | ------------------- | ------------------ | ----------------------------------------------------------- |
| Images    | `ImageUploader`     | `/api/upload`      | Multipart, file field `file`                                |
| Files     | `FileUploader`      | `/api/upload/file` | Multipart, file field `file`                                |
| Text      | `TextUploader`      | `/api/upload/text` | URL-encoded, `text={input}`                                 |
| Shortener | `URLShortener`      | `/api/shorten`     | URL-encoded, `url={input}`                                  |
| Sharing   | `URLSharingService` | `/api/share`       | URL-encoded, `url={input}`; returns the share page as `url` |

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

# Short link / share page
curl -X POST "http://localhost:3001/api/shorten" \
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

`/i/:shortId`, `/f/:shortId`, `/p/:shortId` and `/l/:shortId` are server-rendered by the SvelteKit web app, which fetches `GET /api/shares/:shortId` and shows the app's own viewer, password form, one-time and processing states with Open Graph metadata. `/i/:shortId/raw` and `/t/:shortId` serve the original/thumbnail; `/f/:shortId/raw` downloads with `Content-Disposition: attachment`; `/p/:shortId/raw` serves the paste text; `/s/:shortId` redirects to an `http`/`https` destination.

### Protected and one-time shares

Add three optional headers to any upload request:

| Header                  | Value              | Effect                                                                                                                                               |
| ----------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `X-Kuva-Share-Password` | 8–200 characters   | Encrypts the content at rest with AES-256-GCM. The key is derived from the password with scrypt; only an Argon2id hash and a random salt are stored. |
| `X-Kuva-Delete-On-Read` | `1` or `true`      | Deletes the upload the first time its content is served. A second request returns `404`.                                                             |
| `X-Kuva-Expires-At`     | ISO 8601 date-time | Stops serving the share at that instant; every public route returns `404` afterwards.                                                                |

Protected files, images, pastes and link destinations are encrypted before they are written. The password itself is never stored, and protected payloads never appear in the gallery DTO (`textPreview` and `targetUrl` are `null`). Protected and one-time images have no thumbnail (`thumbnailUrl: null`) and `/t/:shortId` returns `404`, so previews cannot leak or consume them.

Set `X-Kuva-Expires-At` to an ISO 8601 date-time in the future to stop serving the share after that instant. Every public route — image, thumbnail, file, paste, short link, share page and unlock form — returns `404` once expired. A dedicated cleanup container then removes the row, its stored files and its quota usage; until that sweep runs, the upload stays in the owner's gallery marked as expired.

Requesting protected content without a valid unlock cookie returns `401`. Opening the share page (`/i`, `/f`, `/p` or `/l`) shows a password form; a successful `POST /api/shares/:shortId/unlock` sets an HttpOnly, `SameSite=Lax` cookie bound to that share for 30 minutes and redirects back. Subsequent raw requests decrypt with the key carried inside that encrypted cookie. API clients can post the form directly with `password` and an optional same-origin `next` path.

One-time content is consumed by the read that reveals it: a raw image request, a file download, a paste page/raw request, or a share-link page/redirect. The public image page embeds the raw image, so opening it in a browser counts as the read; link-preview crawlers receive the branded fallback card instead, so a Discord or Slack unfurl does not consume the share. Consumption is atomic: concurrent requests race for the same row and only one receives the content.

`GET /api/upload/:id?token=…` deletes without a session (the desktop clients' deletion URL format); signed-in owners can use `DELETE /api/uploads/:id` or bulk-delete `POST /api/uploads/bulk-delete`.

---
