# AI workflow note

> **Before submitting: read this once and edit anything that doesn't match what you personally did.** It is written from the actual build session; the sentences about your own review and decisions are yours to confirm.

## Tools used
- Claude (claude.ai chat, with a code sandbox) to scaffold and write the backend, frontend, tests and docs.

## Where AI materially sped things up
- Producing the full first pass of a coherent slice (API, SQLite schema, sharing rules, editor UI, tests) in one sitting.
- Writing the Markdown-subset importer and the HTML sanitizer, which are tedious to hand-write.
- Generating the browser end-to-end script used for verification.

## What I changed or rejected
- **Rejected** a framework + npm dependency stack (Express, better-sqlite3, mammoth) in favour of zero dependencies (Node built-ins), so reviewers have nothing to install and the build can't break on a native module. This cost `.docx` import, which I scoped out and documented.
- **Rejected** trusting editor HTML: added a server-side allow-list sanitizer and plain-text paste after considering that shared documents render in other users' browsers.
- **Rejected** silent last-write-wins: added a version counter and 409 conflict banner.
- **Fixed AI-written bugs found in review/testing:** (1) saving on navigate-away silently did nothing because the editor context was cleared before the flush; (2) the "Load latest version" action leaked the old polling timer and listeners; (3) `/api/me` returned 401 for logged-out users, creating console noise; (4) the `npm test` glob did not run on this Node version; (5) empty paragraphs/list items were stored as `<p></p>`, which collapse to nothing in the browser, so the sanitizer now keeps them as `<p><br></p>`; (6) a whitespace-only upload filename produced a 400 instead of a default title; (7) running on Node older than 22.13 crashed with a stack trace, so it now prints a clear upgrade message.

## Scope judgment on stretch items
I let the AI propose options, then chose two (export, presence) and rejected version history and comments as too large for the timebox, matching the brief's "one small enhancement" guidance.

## How correctness was verified
- **Automated:** 15 API tests (`npm test`) covering auth, CRUD, formatting round-trip, sanitization, validation, optimistic-concurrency 409, the full sharing lifecycle (no access, viewer read-only, editor edit, revoke), share validation, file upload, import into an existing document, leave/delete access removal, logout, and cross-site request refusal.
- **End to end in a real browser (Playwright/Chromium):** two separate users - Alice creates a doc, formats it (bold, H2, bullet list), reloads and confirms it persisted, shares it with Bob as view-only; Bob sees it under "Shared with me", has no toolbar and a non-editable page; Alice's later edit appears on Bob's screen via polling; a `.md` upload becomes a formatted document; presence avatars appear on both users' screens; the read-only viewer downloads a correct Markdown export; print view hides the toolbar; no unexpected console errors.
- **Manual checks:** path-traversal requests to the static server return 404; unsupported upload types and unknown share emails produce clear UI errors.
- **Not verified:** Firefox/Safari, mobile layouts, and behaviour with many simultaneous editors.
