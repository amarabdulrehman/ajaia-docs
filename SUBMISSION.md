# Submission - Ajaia AI-Native Full Stack Developer Assignment
Candidate: Amar Abdur Rehman

## Links
- Live product: **<PASTE DEPLOYED URL>**
- Walkthrough video: **<PASTE LOOM/YOUTUBE URL>** (also in `VIDEO_URL.txt`)

## Test accounts (no passwords; click to sign in)
alice@example.com, bob@example.com, carol@example.com.
Sharing demo: sign in as Alice in one browser and Bob in an incognito window. Alice's "Welcome to Ajaia Docs" is shared with Bob as editor; Bob's "Bob's meeting notes" is shared with Alice as view-only.

## What is included
| Path | Contents |
|---|---|
| `server.js` | Backend: API, auth, sharing, sanitizer, importer, SQLite |
| `public/` | Frontend (index.html, style.css, app.js) |
| `test/api.test.js` | 12 automated tests |
| `README.md` | Setup, run, test, deploy, features |
| `ARCHITECTURE.md` | Architecture note and tradeoffs |
| `AI_WORKFLOW.md` | AI workflow note |
| `Dockerfile`, `render.yaml` | Deployment config |
| `screenshots/` | Owner editor view, viewer (read-only) view |
| `VIDEO_URL.txt` | Walkthrough video URL |
| `ASSIGNMENT_BRIEF.md` | Working note: the original assignment text, for context (not a required deliverable) |
| `STATUS.md` | Working note: what is done, what is left, and a critical review (not a required deliverable) |
| `.gitignore`, `.dockerignore`, `package.json` | Config files |

## What works end to end
Create / rename / edit / auto-save / reopen / delete documents; bold, italic, underline, H1-H3, bulleted and numbered lists; `.txt` and `.md` upload into a new editable document; **stretch: Markdown/PDF export and presence indicators**; share by email as editor or viewer, change role, revoke; Owner vs Shared-with-me distinction; read-only viewer mode; SQLite persistence; live pickup of other users' edits (polling); stale-save conflict banner; input validation and error messages; 12 passing tests.

## Partial / incomplete
- Auth is a demo login, not real authentication; sharing only works with existing accounts (the 3 seeded users).
- `.docx` upload is not supported (only `.txt`, `.md`; stated in the UI).
- No real-time co-editing (no cursors/merge); concurrent edits are detected, not merged.
- Free-tier hosting has an ephemeral disk: data resets on restart/redeploy (demo data is re-seeded).
- PDF export uses the browser print dialog (not a server-rendered PDF). Presence is in-memory (single server instance).
- Tested in Chromium only.

## Next with 2-4 more hours
Tiptap + Yjs real-time collaboration, Postgres/persistent volume, `.docx` import and server-rendered PDF export, version history, Playwright tests in CI.
