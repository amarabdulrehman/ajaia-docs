# Architecture note

## What I prioritized and why
The brief rewards depth in a few areas, so I put the effort into: (1) an editing flow that never loses work (auto-save, flush on navigate, conflict detection), (2) correct access logic enforced on the server, and (3) a build reviewers can run in one command. Everything else was cut deliberately (see below).

## Stack
- **Backend:** Node's built-in `http` + `node:sqlite`. No framework, no npm dependencies. Reviewers need nothing but Node 22 and nothing can fail at `npm install`. The cost is a hand-rolled router (about 15 routes), which is fine at this size; past that I'd move to Express/Fastify.
- **Frontend:** vanilla JS single page, hash routing, no build step. The editor is a `contenteditable` surface driven by `document.execCommand`. `execCommand` is deprecated on paper but works in all major browsers and avoids a build toolchain. For production I'd swap to Tiptap/ProseMirror for a real document model and collaboration support.
- **Storage:** SQLite. Tables: `users`, `docs`, `shares(doc_id, user_id, role)`, `sessions`.

## Access model
- Roles per document: `owner` (docs.owner_id), `editor` and `viewer` (rows in `shares`).
- One function (`loadDoc`) resolves a user's role and is the single gate for every document route. Viewers get 403 on write; only the owner can delete/share/unshare (a collaborator may remove only their own access, i.e. "leave"). Users with no access get 404, not 403, so document existence is not leaked.
- Auth is a **demo login** (pick a seeded account, HttpOnly SameSite cookie session). It exists to make sharing demonstrable; it is not real authentication.

## Content & safety
- Documents are stored as HTML. Because shared documents are rendered in other users' browsers, the server runs an allow-list sanitizer on every write (keeps `p br h1-h3 ul ol li strong b em i u div`, strips all attributes and everything else). Pasting is forced to plain text on the client as a second layer. A CSP header is also set.
- Uploads are read as text on the client and converted server-side (`.txt` to paragraphs, `.md` through a small Markdown-subset converter that escapes HTML), then sanitized like any other content. The same converter backs two flows: a new document (`POST /api/upload`) and appending to an existing one (`POST /api/docs/:id/import`, owner/editor only, with the same version check as saves). Non-GET API requests whose `Origin` does not match the host are refused (CSRF defence on top of `SameSite=Lax`).

## Saving and concurrency
- Auto-save 700 ms after typing stops; also on blur, Ctrl+S, and when navigating away.
- Each document has a `version`. The client sends `baseVersion`; a mismatch returns 409 and the UI shows a banner to load the latest version. This avoids silent last-write-wins data loss without implementing OT/CRDT.
- Other users' changes are picked up by 4-second polling when the local editor has no unsaved changes. Polling was chosen over WebSockets as the cheapest approach that makes sharing visibly live.

## Stretch items I chose (and why)
The brief allows one small enhancement and warns against scope creep, so I picked two that reinforce the sharing story without new tables or a new editor model:
- **Export:** Markdown is generated server-side from the same sanitized HTML (`htmlToMarkdown`, the inverse of the importer) and honors the normal access check, so viewers can export too. PDF uses the browser's print dialog plus a print stylesheet instead of a server-side PDF renderer, which keeps the app dependency-free; the tradeoff is that the PDF's look depends on the browser.
- **Presence:** a 5-second heartbeat endpoint returns the other people who pinged the same document in the last 12 seconds. State is **in-memory and per process** on purpose (it is ephemeral and needs no schema); running more than one server instance would require a shared store such as Redis.
- Skipped: version history and comments (each needs new tables, UI and permission rules; not worth the risk in the timebox).

## Deliberately deprioritized
Real-time co-editing / cursors (needs CRDT), `.docx` import, real auth/invites for unknown emails, version history, comments, per-document rich media, mobile polish.

## What I'd build next (2-4 hours)
1. Tiptap editor + Yjs for real-time collaboration and presence
2. Postgres (or a persistent volume) for durable hosting
3. `.docx` import (mammoth) and a server-rendered PDF export
4. Version history using the existing `version` counter (snapshot table)
5. Integration tests against the browser (Playwright) in CI
