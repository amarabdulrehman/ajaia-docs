# Ajaia Docs

A lightweight collaborative document editor (Google Docs-inspired): rich-text editing, file import, owner/shared sharing, SQLite persistence.

## Requirements
- Node.js **>= 22.13** (uses the built-in `node:sqlite`; **no `npm install` needed, zero dependencies**)

## Run locally
```bash
node server.js          # or: npm start
# open http://localhost:3000
```
Environment variables: `PORT` (default 3000), `DB_PATH` (default `./data.sqlite`).
The database file and demo data are created automatically on first start.

## Run the tests
```bash
npm test
```
15 API tests (node:test): auth, create/rename/edit/reopen, XSS sanitization, validation + version conflict, full sharing lifecycle, share validation, `.md`/`.txt` upload, Markdown export (all roles, strangers refused), presence, import-into-document (roles + version check), leave/delete access removal, logout, cross-site request refusal, health check.

## Demo accounts (no passwords - demo login)
| Email | Name |
|---|---|
| alice@example.com | Alice Johnson |
| bob@example.com | Bob Smith |
| carol@example.com | Carol Diaz |

**To see sharing:** sign in as Alice in one browser window and as Bob in a private/incognito window (sessions are cookie-based, so two users need two browser profiles). On a fresh database, Alice's "Welcome to Ajaia Docs" is already shared with Bob (can edit) and Bob's "Bob's meeting notes" is shared with Alice (view only).

## Features
- Create, rename, edit, auto-save, reopen, delete documents
- Formatting: bold, italic, underline, H1/H2/H3, normal text, bulleted and numbered lists (toolbar + Ctrl+B/I/U)
- **File upload:** `.txt` and `.md` (max 1 MB) become a new editable document from the dashboard, or are appended to the open document with **Import .txt / .md** in the editor (headings, lists, bold/italic are converted from Markdown). Other types are rejected with a clear message. **`.docx` is not supported.**
- Sharing: owner can share by email as *Can edit* or *View only*, change the role, or remove access. Everyone with access sees an "Owner / Shared with" line in the editor, and a shared user can **Leave** a document from the dashboard. Dashboard separates **My documents** (Owner badge) from **Shared with me** (shared-by + role badge). Viewers get a read-only page with no toolbar.
- Persistence in SQLite; formatting stored as sanitized HTML
- **Stretch 1, Export:** *Export .md* downloads the document as Markdown (works for owner, editor and viewer; underline is kept as `<u>` because Markdown has none). *Export PDF* opens the browser's print dialog (choose "Save as PDF"); print styles hide the app chrome so only the document is printed.
- **Stretch 2, Presence:** avatars and "Bob is viewing / editing" show who else has the document open (5 s heartbeat, 12 s timeout)
- Edits by other users appear automatically (4 s polling); a stale save is rejected with a "load latest" banner instead of silently overwriting

## Deployment
**Live:** https://ajaia-docs-production-ce649160.up.railway.app

Deployed on **Railway** from this GitHub repo using the `Dockerfile` (Railway sets `PORT`; health check at `/healthz`). Every push to `main` redeploys. A `render.yaml` is also included for Render (Docker runtime). Any host that runs a Docker container or Node 22.13+ works.

**Caveat:** the hosted service has no persistent volume attached, so the SQLite file is reset when the service restarts or redeploys. Demo users and demo documents are re-seeded automatically, so reviewers can always test. For durable production data, attach a persistent volume at `/data` (the Docker image's default `DB_PATH`) or move to Postgres (see ARCHITECTURE.md).

## Project layout
```
server.js          HTTP server, API, auth, sharing logic, sanitizer, markdown import, SQLite
public/            index.html, style.css, app.js (vanilla JS single-page UI, no build step)
test/api.test.js   automated tests
Dockerfile, render.yaml
```
