'use strict';
/**
 * Ajaia Docs - lightweight collaborative document editor.
 * Zero npm dependencies: Node's built-in http + node:sqlite (Node >= 22.13).
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  console.error(`Ajaia Docs needs Node.js 22.13 or newer (built-in node:sqlite). You are running ${process.version}.\nInstall the current LTS from https://nodejs.org and run again.`);
  process.exit(1);
}

const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 3 * 1024 * 1024;
const MAX_CONTENT = 2 * 1024 * 1024;
const MAX_UPLOAD = 1024 * 1024;
const UPLOAD_EXTS = ['.txt', '.md', '.markdown'];
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ---------- content helpers ---------- */

const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Allow-list sanitizer: keeps a few formatting tags, strips ALL attributes and everything else.
const ALLOWED_TAGS = new Set(['p', 'br', 'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'u', 'div']);
function sanitizeHtml(html) {
  html = String(html).replace(/<(script|style|iframe|object|embed)\b[\s\S]*?<\/\1\s*>/gi, '');
  return html
    .split(/(<[^>]*>)/)
    .map((tok) => {
      if (tok.startsWith('<') && tok.endsWith('>')) {
        const m = /^<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9]*)/.exec(tok);
        if (!m) return '';
        const name = m[2].toLowerCase();
        if (!ALLOWED_TAGS.has(name)) return '';
        if (name === 'br') return m[1] ? '' : '<br>';
        return m[1] ? `</${name}>` : `<${name}>`;
      }
      return tok.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    })
    .join('')
    .replace(/<(p|h1|h2|h3|li)><\/\1>/g, '<$1><br></$1>'); // empty blocks collapse in browsers; keep them editable
}

function inlineMd(s) {
  return escText(s)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
}

// Small markdown subset: #/##/### headings, -/*/+ bullets, 1. numbered, **bold**, *italic*, paragraphs.
function markdownToHtml(md) {
  const out = [];
  let list = null; // 'ul' | 'ol'
  let para = [];
  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(inlineMd).join('<br>')}</p>`);
    para = [];
  };
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const raw of md.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) {
      flushPara();
      closeList();
    } else if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) {
      flushPara();
      closeList();
      out.push(`<h${m[1].length}>${inlineMd(m[2])}</h${m[1].length}>`);
    } else if ((m = /^\s*[-*+]\s+(.*)$/.exec(line))) {
      flushPara();
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inlineMd(m[1])}</li>`);
    } else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
      flushPara();
      if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
      out.push(`<li>${inlineMd(m[1])}</li>`);
    } else {
      closeList();
      para.push(line);
    }
  }
  flushPara();
  closeList();
  return out.join('');
}

function textToHtml(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .filter((p) => p.trim())
    .map((p) => `<p>${escText(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

// Inverse of the importer for the small tag set the sanitizer allows (used by Export).
function htmlToMarkdown(html) {
  const decode = (t) => t.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const mdEscape = (t) => t.replace(/([\\*_`])/g, '\\$1');
  const lists = [];
  let out = '';
  for (const tok of String(html).split(/(<[^>]*>)/)) {
    if (!tok) continue;
    const m = /^<(\/?)([a-z0-9]+)>$/.exec(tok);
    if (!m) { out += mdEscape(decode(tok)); continue; }
    const close = !!m[1];
    const tag = m[2];
    if (/^h[1-3]$/.test(tag)) out += close ? '\n\n' : `\n\n${'#'.repeat(Number(tag[1]))} `;
    else if (tag === 'p' || tag === 'div') out += '\n\n';
    else if (tag === 'br') out += '\n';
    else if (tag === 'strong' || tag === 'b') out += '**';
    else if (tag === 'em' || tag === 'i') out += '*';
    else if (tag === 'u') out += close ? '</u>' : '<u>'; // Markdown has no underline
    else if (tag === 'ul' || tag === 'ol') {
      if (close) { lists.pop(); out += '\n\n'; } else { lists.push({ type: tag, n: 0 }); out += '\n'; }
    } else if (tag === 'li' && !close) {
      const l = lists[lists.length - 1] || { type: 'ul', n: 0 };
      l.n += 1;
      out += `\n${'  '.repeat(Math.max(0, lists.length - 1))}${l.type === 'ol' ? `${l.n}. ` : '- '}`;
    }
  }
  return `${out.replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

/* ---------- database ---------- */

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS docs (
      id INTEGER PRIMARY KEY,
      owner_id INTEGER NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS shares (
      doc_id INTEGER NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      role TEXT NOT NULL CHECK (role IN ('viewer','editor')),
      PRIMARY KEY (doc_id, user_id));
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id));
  `);
  return db;
}

const SEED_USERS = [
  ['alice@example.com', 'Alice Johnson'],
  ['bob@example.com', 'Bob Smith'],
  ['carol@example.com', 'Carol Diaz'],
];

/* ---------- app ---------- */

function createApp(dbFile = ':memory:', { seedDocs = true } = {}) {
  const db = openDb(dbFile);
  const now = () => new Date().toISOString();

  const q = {
    userByEmail: db.prepare('SELECT id, email, name FROM users WHERE email = ?'),
    allUsers: db.prepare('SELECT id, email, name FROM users ORDER BY name'),
    userBySession: db.prepare(
      'SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?'),
    insertSession: db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
    insertDoc: db.prepare(
      'INSERT INTO docs (owner_id, title, content, version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)'),
    doc: db.prepare('SELECT * FROM docs WHERE id = ?'),
    updateDoc: db.prepare(
      'UPDATE docs SET title = ?, content = ?, version = version + 1, updated_at = ? WHERE id = ?'),
    deleteDoc: db.prepare('DELETE FROM docs WHERE id = ?'),
    owned: db.prepare(
      `SELECT d.id, d.title, d.updated_at,
              (SELECT COUNT(*) FROM shares s WHERE s.doc_id = d.id) AS share_count
       FROM docs d WHERE d.owner_id = ? ORDER BY d.updated_at DESC`),
    shared: db.prepare(
      `SELECT d.id, d.title, d.updated_at, s.role, u.name AS owner_name, u.email AS owner_email
       FROM shares s JOIN docs d ON d.id = s.doc_id JOIN users u ON u.id = d.owner_id
       WHERE s.user_id = ? ORDER BY d.updated_at DESC`),
    share: db.prepare('SELECT role FROM shares WHERE doc_id = ? AND user_id = ?'),
    upsertShare: db.prepare(
      `INSERT INTO shares (doc_id, user_id, role) VALUES (?, ?, ?)
       ON CONFLICT(doc_id, user_id) DO UPDATE SET role = excluded.role`),
    deleteShare: db.prepare('DELETE FROM shares WHERE doc_id = ? AND user_id = ?'),
    sharesOf: db.prepare(
      `SELECT u.id AS user_id, u.email, u.name, s.role FROM shares s
       JOIN users u ON u.id = s.user_id WHERE s.doc_id = ? ORDER BY u.name`),
  };

  // Presence is ephemeral by design: in-memory, per process, 12 s TTL (see ARCHITECTURE.md).
  const presence = new Map(); // docId -> Map(userId -> { name, email, typing, seen })
  const PRESENCE_TTL_MS = 12000;
  function touchPresence(doc, user, typing) {
    let m = presence.get(doc.id);
    if (!m) { m = new Map(); presence.set(doc.id, m); }
    const t = Date.now();
    m.set(user.id, { name: user.name, email: user.email, typing, seen: t });
    const others = [];
    for (const [uid, p] of m) {
      if (t - p.seen > PRESENCE_TTL_MS) { m.delete(uid); continue; }
      if (uid !== user.id) others.push({ name: p.name, email: p.email, typing: p.typing });
    }
    return others;
  }

  // Seed demo accounts (idempotent) and, on a fresh database, a couple of demo docs.
  const insUser = db.prepare('INSERT OR IGNORE INTO users (email, name) VALUES (?, ?)');
  SEED_USERS.forEach(([e, n]) => insUser.run(e, n));
  if (seedDocs && !db.prepare('SELECT 1 FROM docs LIMIT 1').get()) {
    const alice = q.userByEmail.get('alice@example.com');
    const bob = q.userByEmail.get('bob@example.com');
    const t = now();
    const d1 = q.insertDoc.run(alice.id, 'Welcome to Ajaia Docs', sanitizeHtml(
      '<h1>Welcome to Ajaia Docs</h1><p>This document is owned by <strong>Alice</strong> and shared with Bob as an <em>editor</em>.</p>' +
      '<ul><li>Try the formatting toolbar</li><li>Upload a .txt or .md file from the dashboard</li><li>Sign in as Bob to see it under "Shared with me"</li></ul>'), t, t);
    q.upsertShare.run(d1.lastInsertRowid, bob.id, 'editor');
    const d2 = q.insertDoc.run(bob.id, "Bob's meeting notes", sanitizeHtml(
      '<h2>Meeting notes</h2><ol><li>Review roadmap</li><li>Assign owners</li></ol><p>Shared with Alice as <u>view-only</u>.</p>'), t, t);
    q.upsertShare.run(d2.lastInsertRowid, alice.id, 'viewer');
  }

  /* --- helpers --- */
  const roleFor = (doc, userId) =>
    doc.owner_id === userId ? 'owner' : (q.share.get(doc.id, userId) || {}).role || null;

  function loadDoc(user, id) {
    const doc = q.doc.get(id);
    const role = doc && roleFor(doc, user.id);
    if (!doc || !role) throw new HttpError(404, 'Document not found'); // 404 for no-access: don't leak existence
    return { doc, role };
  }

  function cleanTitle(t) {
    if (typeof t !== 'string') throw new HttpError(400, 'Title must be a string');
    t = t.trim();
    if (!t || t.length > 120) throw new HttpError(400, 'Title must be 1-120 characters');
    return t;
  }

  function cleanContent(c) {
    if (typeof c !== 'string') throw new HttpError(400, 'Content must be a string');
    if (c.length > MAX_CONTENT) throw new HttpError(413, 'Document is too large');
    return sanitizeHtml(c);
  }

  const send = (res, status, body, headers = {}) => {
    const data = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(data);
  };

  const getCookie = (req, name) => {
    for (const part of (req.headers.cookie || '').split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === name) return decodeURIComponent(v.join('='));
    }
    return null;
  };

  async function readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) throw new HttpError(413, 'Request too large');
      chunks.push(c);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    if (!text) return {};
    try {
      const v = JSON.parse(text);
      if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error();
      return v;
    } catch {
      throw new HttpError(400, 'Invalid JSON body');
    }
  }

  // Validate an uploaded text file and convert it to sanitized HTML (shared by "new doc" and "import into doc").
  function convertUpload(body) {
    const filename = typeof body.filename === 'string' ? body.filename : '';
    const ext = path.extname(filename).toLowerCase();
    if (!UPLOAD_EXTS.includes(ext)) throw new HttpError(400, 'Unsupported file type. Upload a .txt or .md file.');
    if (typeof body.text !== 'string') throw new HttpError(400, 'Missing file contents');
    if (Buffer.byteLength(body.text) > MAX_UPLOAD) throw new HttpError(413, 'File is too large (max 1 MB)');
    if (body.text.includes('\u0000')) throw new HttpError(400, 'File does not look like text');
    const html = ext === '.txt' ? textToHtml(body.text) : markdownToHtml(body.text);
    const title = cleanTitle(path.basename(filename, ext).trim().slice(0, 120) || 'Imported document');
    return { html: sanitizeHtml(html), title };
  }

  const createDoc = (ownerId, title, html) => {
    const t = now();
    const r = q.insertDoc.run(ownerId, title, html, t, t);
    return q.doc.get(r.lastInsertRowid);
  };

  /* --- API --- */
  async function api(req, res, url) {
    const { pathname } = url;
    const method = req.method;
    let m;

    // CSRF defence in depth (on top of SameSite=Lax): a cross-site browser request carries a foreign Origin.
    if (method !== 'GET' && req.headers.origin) {
      let originHost = null;
      try { originHost = new URL(req.headers.origin).host; } catch { /* malformed */ }
      const ownHosts = [req.headers.host, ...String(req.headers['x-forwarded-host'] || '').split(',').map((h) => h.trim())];
      if (!originHost || !ownHosts.includes(originHost)) throw new HttpError(403, 'Cross-site request refused');
    }

    if (method === 'GET' && pathname === '/api/users') {
      // Demo only: lists seeded accounts so reviewers can pick one. Real auth would not expose this.
      return send(res, 200, { users: q.allUsers.all() });
    }

    if (method === 'POST' && pathname === '/api/login') {
      const body = await readJson(req);
      const user = typeof body.email === 'string' && q.userByEmail.get(body.email.trim().toLowerCase());
      if (!user) throw new HttpError(401, 'Unknown account');
      const token = crypto.randomBytes(24).toString('hex');
      q.insertSession.run(token, user.id);
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      return send(res, 200, { user }, {
        'Set-Cookie': `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`,
      });
    }

    const token = getCookie(req, 'sid');
    const user = token && q.userBySession.get(token);
    if (method === 'GET' && pathname === '/api/me') return send(res, 200, { user: user || null });

    // everything below needs a session
    if (!user) throw new HttpError(401, 'Not signed in');

    if (method === 'POST' && pathname === '/api/logout') {
      q.deleteSession.run(token);
      return send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });
    }

    if (method === 'GET' && pathname === '/api/docs') {
      return send(res, 200, { owned: q.owned.all(user.id), shared: q.shared.all(user.id) });
    }

    if (method === 'POST' && pathname === '/api/docs') {
      const body = await readJson(req);
      const title = body.title === undefined ? 'Untitled document' : cleanTitle(body.title);
      const doc = createDoc(user.id, title, '');
      return send(res, 201, { id: doc.id });
    }

    if (method === 'POST' && pathname === '/api/upload') {
      const { html, title } = convertUpload(await readJson(req));
      const doc = createDoc(user.id, title, html);
      return send(res, 201, { id: doc.id });
    }

    // Import a file into an existing document (appended at the end). Owner or editor only.
    if ((m = /^\/api\/docs\/(\d+)\/import$/.exec(pathname)) && method === 'POST') {
      const { doc, role } = loadDoc(user, Number(m[1]));
      if (role === 'viewer') throw new HttpError(403, 'You have view-only access to this document');
      const body = await readJson(req);
      if (body.baseVersion !== undefined && body.baseVersion !== doc.version) {
        throw new HttpError(409, 'This document was changed by someone else');
      }
      const { html } = convertUpload(body);
      const content = cleanContent(doc.content + html);
      const updated = now();
      q.updateDoc.run(doc.title, content, updated, doc.id);
      return send(res, 200, { content, version: doc.version + 1, updated_at: updated });
    }

    if ((m = /^\/api\/docs\/(\d+)$/.exec(pathname))) {
      const id = Number(m[1]);
      const { doc, role } = loadDoc(user, id);

      if (method === 'GET') {
        const owner = db.prepare('SELECT name, email FROM users WHERE id = ?').get(doc.owner_id);
        return send(res, 200, {
          doc: { id: doc.id, title: doc.title, content: doc.content, version: doc.version, updated_at: doc.updated_at },
          role,
          owner,
          shares: q.sharesOf.all(id), // everyone with access can see who else has it; only the owner can change it
        });
      }
      if (method === 'PUT') {
        if (role === 'viewer') throw new HttpError(403, 'You have view-only access to this document');
        const body = await readJson(req);
        if (body.baseVersion !== undefined && body.baseVersion !== doc.version) {
          throw new HttpError(409, 'This document was changed by someone else');
        }
        const title = body.title === undefined ? doc.title : cleanTitle(body.title);
        const content = body.content === undefined ? doc.content : cleanContent(body.content);
        const updated = now();
        q.updateDoc.run(title, content, updated, id);
        return send(res, 200, { version: doc.version + 1, updated_at: updated });
      }
      if (method === 'DELETE') {
        if (role !== 'owner') throw new HttpError(403, 'Only the owner can delete a document');
        q.deleteDoc.run(id);
        presence.delete(id);
        return send(res, 200, { ok: true });
      }
    }

    if ((m = /^\/api\/docs\/(\d+)\/share$/.exec(pathname)) && method === 'POST') {
      const { doc, role } = loadDoc(user, Number(m[1]));
      if (role !== 'owner') throw new HttpError(403, 'Only the owner can share this document');
      const body = await readJson(req);
      if (typeof body.email !== 'string' || !body.email.trim()) throw new HttpError(400, 'Email is required');
      if (!['viewer', 'editor'].includes(body.role)) throw new HttpError(400, 'Role must be viewer or editor');
      const target = q.userByEmail.get(body.email.trim().toLowerCase());
      if (!target) throw new HttpError(404, 'No user with that email');
      if (target.id === doc.owner_id) throw new HttpError(400, 'You already own this document');
      q.upsertShare.run(doc.id, target.id, body.role);
      return send(res, 200, { shares: q.sharesOf.all(doc.id) });
    }

    if ((m = /^\/api\/docs\/(\d+)\/share\/(\d+)$/.exec(pathname)) && method === 'DELETE') {
      const { doc, role } = loadDoc(user, Number(m[1]));
      const target = Number(m[2]);
      // The owner can remove anyone; a collaborator can only remove themselves ("leave").
      if (role !== 'owner' && target !== user.id) throw new HttpError(403, 'Only the owner can change sharing');
      q.deleteShare.run(doc.id, target);
      if (role !== 'owner') return send(res, 200, { shares: [] });
      return send(res, 200, { shares: q.sharesOf.all(doc.id) });
    }

    if ((m = /^\/api\/docs\/(\d+)\/presence$/.exec(pathname)) && method === 'POST') {
      const { doc } = loadDoc(user, Number(m[1]));
      const body = await readJson(req);
      return send(res, 200, { viewers: touchPresence(doc, user, body.typing === true) });
    }

    if ((m = /^\/api\/docs\/(\d+)\/export$/.exec(pathname)) && method === 'GET') {
      const { doc } = loadDoc(user, Number(m[1])); // any role (owner/editor/viewer) may export
      const name = doc.title.replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'document';
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="${name}.md"`,
        'Cache-Control': 'no-store',
      });
      return res.end(htmlToMarkdown(doc.content));
    }

    throw new HttpError(404, 'Not found');
  }

  function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const file = path.normalize(path.join(PUBLIC_DIR, p));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(403, 'Forbidden');
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('Not found');
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/healthz') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else serveStatic(req, res, url);
    } catch (err) {
      if (res.headersSent) return res.end();
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      if (err instanceof URIError) return send(res, 400, { error: 'Bad request' });
      console.error(err);
      send(res, 500, { error: 'Internal server error' });
    }
  });

  return { server, db };
}

module.exports = { createApp, sanitizeHtml, markdownToHtml, textToHtml, htmlToMarkdown };

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const dbFile = process.env.DB_PATH || path.join(__dirname, 'data.sqlite');
  const { server } = createApp(dbFile);
  server.listen(port, '0.0.0.0', () => console.log(`Ajaia Docs on http://localhost:${port} (db: ${dbFile})`));
}
