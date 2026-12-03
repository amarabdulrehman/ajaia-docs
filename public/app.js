'use strict';
/* Ajaia Docs frontend: vanilla JS, no build step. Hash routes: "" = dashboard, "#/doc/<id>" = editor. */

const app = document.getElementById('app');
let me = null;
let ctx = null; // current editor context (null when not in editor)

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmtDate = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ---------- routing ---------- */

async function route() {
  await teardownEditor();
  try { me = (await api('GET', '/api/me')).user; } catch { me = null; }
  if (!me) return renderLogin();
  const m = /^#\/doc\/(\d+)/.exec(location.hash);
  if (m) return renderEditor(Number(m[1]));
  return renderDashboard();
}
window.addEventListener('hashchange', route);

function headerHtml() {
  return `<header class="topbar">
    <a class="brand" href="#">Ajaia Docs</a><span class="spacer"></span>
    <span class="muted">${esc(me.name)} (${esc(me.email)})</span>
    <button id="logout">Switch user</button>
  </header>`;
}
function bindHeader() {
  document.getElementById('logout').onclick = async () => {
    await teardownEditor();
    await api('POST', '/api/logout');
    history.replaceState(null, '', location.pathname);
    route();
  };
}

/* ---------- login ---------- */

async function renderLogin() {
  const { users } = await api('GET', '/api/users');
  app.innerHTML = `<main class="login card">
    <h1>Ajaia Docs</h1>
    <p class="muted">Demo sign-in (no passwords). Pick a seeded account. Open a second browser or private window as another user to try sharing.</p>
    <div class="users">${users.map((u) =>
      `<button data-email="${esc(u.email)}">${esc(u.name)}<small>${esc(u.email)}</small></button>`).join('')}</div>
    <p id="msg" class="error" role="alert"></p>
  </main>`;
  app.querySelectorAll('[data-email]').forEach((b) => {
    b.onclick = async () => {
      try {
        await api('POST', '/api/login', { email: b.dataset.email });
        history.replaceState(null, '', location.pathname);
        route();
      } catch (e) { document.getElementById('msg').textContent = e.message; }
    };
  });
}

/* ---------- dashboard ---------- */

async function renderDashboard() {
  const { owned, shared } = await api('GET', '/api/docs');
  const ownedRows = owned.map((d) => `<div class="row">
      <a class="title" href="#/doc/${d.id}">${esc(d.title)}</a>
      <span class="badge">Owner</span>
      ${d.share_count ? `<span class="badge green">Shared with ${d.share_count}</span>` : ''}
      <span class="muted">${fmtDate(d.updated_at)}</span>
      <button class="danger" data-del="${d.id}" data-title="${esc(d.title)}">Delete</button>
    </div>`).join('');
  const sharedRows = shared.map((d) => `<div class="row">
      <a class="title" href="#/doc/${d.id}">${esc(d.title)}</a>
      <span class="badge gray">Shared by ${esc(d.owner_name)}</span>
      <span class="badge">${d.role === 'editor' ? 'Can edit' : 'View only'}</span>
      <span class="muted">${fmtDate(d.updated_at)}</span>
      <button data-leave="${d.id}" data-title="${esc(d.title)}" title="Remove this document from your list">Leave</button>
    </div>`).join('');

  app.innerHTML = `${headerHtml()}<main class="wrap">
    <div class="actions">
      <button id="new" class="primary">+ New document</button>
      <label class="btn">Upload .txt / .md<input id="file" type="file" accept=".txt,.md,.markdown" hidden></label>
      <span class="muted">Uploads become a new editable document (.txt, .md; max 1 MB).</span>
    </div>
    <p id="msg" class="error" role="alert"></p>
    <h2>My documents</h2>
    <div class="list">${ownedRows || '<div class="empty">No documents yet. Create one or upload a file.</div>'}</div>
    <h2>Shared with me</h2>
    <div class="list">${sharedRows || '<div class="empty">Nothing has been shared with you yet.</div>'}</div>
  </main>`;
  bindHeader();
  const msg = document.getElementById('msg');

  document.getElementById('new').onclick = async () => {
    try {
      const { id } = await api('POST', '/api/docs', {});
      location.hash = `#/doc/${id}`;
    } catch (e) { msg.textContent = e.message; }
  };

  document.getElementById('file').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    msg.textContent = '';
    if (!/\.(txt|md|markdown)$/i.test(file.name)) { msg.textContent = 'Unsupported file type. Please upload a .txt or .md file.'; return; }
    if (file.size > 1024 * 1024) { msg.textContent = 'File is too large (max 1 MB).'; return; }
    try {
      const text = await file.text();
      const { id } = await api('POST', '/api/upload', { filename: file.name, text });
      location.hash = `#/doc/${id}`;
    } catch (err) { msg.textContent = err.message; }
  };

  app.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm(`Delete "${b.dataset.title}"? This also removes it for anyone it is shared with.`)) return;
      try { await api('DELETE', `/api/docs/${b.dataset.del}`); renderDashboard(); }
      catch (e) { msg.textContent = e.message; }
    };
  });

  app.querySelectorAll('[data-leave]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm(`Leave "${b.dataset.title}"? You will lose access until the owner shares it again.`)) return;
      try { await api('DELETE', `/api/docs/${b.dataset.leave}/share/${me.id}`); renderDashboard(); }
      catch (e) { msg.textContent = e.message; }
    };
  });
}

/* ---------- editor ---------- */

async function teardownEditor() {
  if (!ctx) return;
  const c = ctx;
  clearInterval(c.poll);
  clearInterval(c.presence);
  clearTimeout(c.timer);
  document.removeEventListener('selectionchange', c.onSel);
  window.removeEventListener('beforeunload', c.onUnload);
  if (c.dirty && !c.conflict && !c.saving) await c.flush(); // best-effort save when navigating away
  ctx = null;
}

async function renderEditor(id) {
  let data;
  try { data = await api('GET', `/api/docs/${id}`); }
  catch (e) {
    app.innerHTML = `${headerHtml()}<main class="wrap"><p class="error">${esc(e.message)}</p><a href="#">&larr; Back to documents</a></main>`;
    bindHeader();
    return;
  }
  const { doc, role, owner } = data;
  const canEdit = role !== 'viewer';
  const roleLabel = role === 'owner' ? 'Owner' : role === 'editor' ? `Shared by ${owner.name} · Can edit` : `Shared by ${owner.name} · View only`;

  app.innerHTML = `${headerHtml()}
    <div class="docbar">
      <a href="#">&larr; Documents</a>
      <input id="title" maxlength="120" value="${esc(doc.title)}" ${canEdit ? '' : 'disabled'} aria-label="Document title">
      <span class="badge ${role === 'owner' ? '' : 'gray'}">${esc(roleLabel)}</span>
      <span id="status" aria-live="polite">${canEdit ? 'Saved' : 'Read-only'}</span>
      <span id="presence" class="presence" aria-live="polite"></span>
      <span class="spacer"></span>
      ${canEdit ? `<label class="btn" title="Append a .txt or .md file to the end of this document (max 1 MB)">Import .txt / .md<input id="importFile" type="file" accept=".txt,.md,.markdown" hidden></label>` : ''}
      <a class="btn" id="mdBtn" href="/api/docs/${id}/export" download title="Download as Markdown">Export .md</a>
      <button id="pdfBtn" title="Opens the print dialog; choose Save as PDF">Export PDF</button>
      ${role === 'owner' ? '<button id="shareBtn" class="primary">Share</button>' : ''}
    </div>
    <div class="access muted" id="access"></div>
    <div id="banner"></div>
    ${canEdit ? `<div class="toolbar" id="toolbar" role="toolbar" aria-label="Formatting">
      <button data-cmd="bold" title="Bold (Ctrl+B)"><b>B</b></button>
      <button data-cmd="italic" title="Italic (Ctrl+I)"><i>I</i></button>
      <button data-cmd="underline" title="Underline (Ctrl+U)"><u>U</u></button>
      <span class="sep"></span>
      <button data-cmd="formatBlock" data-val="<h1>" data-block="h1" title="Heading 1">H1</button>
      <button data-cmd="formatBlock" data-val="<h2>" data-block="h2" title="Heading 2">H2</button>
      <button data-cmd="formatBlock" data-val="<h3>" data-block="h3" title="Heading 3">H3</button>
      <button data-cmd="formatBlock" data-val="<p>" data-block="p" title="Normal text">Normal</button>
      <span class="sep"></span>
      <button data-cmd="insertUnorderedList" title="Bulleted list">&bull; List</button>
      <button data-cmd="insertOrderedList" title="Numbered list">1. List</button>
    </div>` : ''}
    <main id="page" class="page" contenteditable="${canEdit}" spellcheck="true" aria-label="Document body"></main>
    <dialog id="shareDlg"></dialog>`;
  bindHeader();

  const page = document.getElementById('page');
  const titleEl = document.getElementById('title');
  const statusEl = document.getElementById('status');
  page.innerHTML = doc.content || '<p><br></p>'; // server stores sanitized HTML only

  const c = (ctx = { id, version: doc.version, dirty: false, saving: false, conflict: false, timer: null, poll: null });
  const setStatus = (t, err) => { statusEl.textContent = t; statusEl.className = err ? 'err' : ''; };

  async function save() {
    if (ctx !== c || c.saving || !c.dirty || c.conflict) return;
    clearTimeout(c.timer);
    c.saving = true;
    c.dirty = false;
    setStatus('Saving…');
    let retryMs = 300;
    try {
      const r = await api('PUT', `/api/docs/${id}`, {
        title: titleEl.value.trim() || 'Untitled document',
        content: page.innerHTML,
        baseVersion: c.version,
      });
      c.version = r.version;
      setStatus(c.dirty ? 'Unsaved changes…' : 'Saved');
    } catch (e) {
      if (e.status === 409) {
        c.conflict = true;
        showConflict();
      } else if (e.status) {
        c.dirty = true; // keep the edit; user must change something to retry
        retryMs = null;
        setStatus(`Not saved: ${e.message}`, true);
      } else {
        c.dirty = true;
        retryMs = 3000;
        setStatus('Offline? Retrying…', true);
      }
    } finally {
      c.saving = false;
      if (c.dirty && !c.conflict && retryMs && ctx === c) c.timer = setTimeout(save, retryMs);
    }
  }
  c.flush = save;

  function markDirty() {
    c.lastInput = Date.now();
    if (c.conflict || !canEdit) return;
    c.dirty = true;
    setStatus('Unsaved changes…');
    clearTimeout(c.timer);
    c.timer = setTimeout(save, 700);
  }

  function showConflict() {
    setStatus('Not saved', true);
    const b = document.getElementById('banner');
    b.innerHTML = `<div class="banner">This document was updated by someone else, so your latest edit was not saved.
      Copy your version first if you want to keep it, then load the latest.
      <button id="copyMine">Copy my version</button>
      <button id="reload" class="primary">Load latest version</button></div>`;
    document.getElementById('copyMine').onclick = async (e) => {
      try { await navigator.clipboard.writeText(page.innerText); e.target.textContent = 'Copied'; }
      catch { e.target.textContent = 'Copy failed: select the text and copy it manually'; }
    };
    document.getElementById('reload').onclick = async () => { c.dirty = false; await teardownEditor(); renderEditor(id); };
  }

  if (canEdit) {
    document.execCommand('defaultParagraphSeparator', false, 'p');
    page.addEventListener('input', markDirty);
    titleEl.addEventListener('input', markDirty);
    page.addEventListener('blur', save);
    page.addEventListener('paste', (e) => { // paste as plain text; avoids foreign styles
      e.preventDefault();
      const t = (e.clipboardData || window.clipboardData).getData('text/plain');
      document.execCommand('insertText', false, t);
    });
    page.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); c.dirty = true; save(); }
    });

    const bar = document.getElementById('toolbar');
    bar.addEventListener('mousedown', (e) => e.preventDefault()); // keep selection in the editor
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-cmd]');
      if (!b) return;
      page.focus();
      document.execCommand(b.dataset.cmd, false, b.dataset.val || null);
      markDirty();
      updateActive();
    });
    const updateActive = () => {
      if (!page.contains(document.getSelection().anchorNode)) return;
      bar.querySelectorAll('button[data-cmd]').forEach((b) => {
        let on = false;
        try {
          if (b.dataset.block) on = document.queryCommandValue('formatBlock').toLowerCase() === b.dataset.block;
          else on = document.queryCommandState(b.dataset.cmd);
        } catch { /* unsupported in this browser */ }
        b.classList.toggle('active', !!on);
      });
    };
    c.onSel = updateActive;
    document.addEventListener('selectionchange', c.onSel);
  }

  c.onUnload = (e) => { if (c.dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', c.onUnload);

  // Poll for changes made by other users (simple alternative to websockets; see ARCHITECTURE.md)
  c.poll = setInterval(async () => {
    if (document.hidden || c.dirty || c.saving || c.conflict) return;
    try {
      const fresh = await api('GET', `/api/docs/${id}`);
      if (ctx !== c || c.dirty || c.saving) return;
      if (fresh.doc.version > c.version) {
        c.version = fresh.doc.version;
        page.innerHTML = fresh.doc.content || '<p><br></p>';
        titleEl.value = fresh.doc.title;
        setStatus('Updated with changes from another user');
      }
    } catch { /* transient; try again next tick */ }
  }, 4000);

  // Presence: heartbeat every 5 s; server returns who else has this document open.
  c.lastInput = 0;
  const presenceEl = document.getElementById('presence');
  const initials = (n) => n.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  async function beat() {
    try {
      const { viewers } = await api('POST', `/api/docs/${id}/presence`, { typing: Date.now() - c.lastInput < 6000 });
      if (ctx !== c) return;
      presenceEl.innerHTML = viewers.length
        ? viewers.map((v) => `<span class="avatar ${v.typing ? 'typing' : ''}" title="${esc(v.name)} (${esc(v.email)}): ${v.typing ? 'editing' : 'viewing'}">${esc(initials(v.name))}</span>`).join('')
          + `<span class="muted">${viewers.map((v) => `${esc(v.name.split(' ')[0])} ${v.typing ? 'is editing' : 'is viewing'}`).join(', ')}</span>`
        : '';
    } catch { /* transient; next beat retries */ }
  }
  beat();
  c.presence = setInterval(beat, 5000);

  document.getElementById('pdfBtn').onclick = () => { // browser print dialog -> "Save as PDF"; print CSS hides the app chrome
    const prev = document.title;
    document.title = titleEl.value.trim() || 'document'; // becomes the default PDF filename
    window.print();
    document.title = prev;
  };

  // Who has access: visible to every role, so collaborators know who else can read or edit.
  const accessEl = document.getElementById('access');
  const drawAccess = (shares) => {
    const others = shares.map((s) => `${esc(s.name)} (${s.role === 'editor' ? 'can edit' : 'view only'})`);
    accessEl.innerHTML = `Owner: ${esc(owner.name)}${others.length ? ` · Shared with: ${others.join(', ')}` : ' · Not shared'}`;
  };
  drawAccess(data.shares);
  c.drawAccess = drawAccess;

  const importInput = document.getElementById('importFile');
  if (importInput) {
    importInput.onchange = async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file || c.conflict) return;
      if (!/\.(txt|md|markdown)$/i.test(file.name)) { setStatus('Unsupported file type. Use .txt or .md.', true); return; }
      if (file.size > 1024 * 1024) { setStatus('File is too large (max 1 MB).', true); return; }
      try {
        if (c.dirty) await save(); // persist local edits first so the import appends to them
        if (c.conflict) return;
        const r = await api('POST', `/api/docs/${id}/import`, { filename: file.name, text: await file.text(), baseVersion: c.version });
        c.version = r.version;
        page.innerHTML = r.content || '<p><br></p>';
        setStatus(`Imported ${file.name}`);
      } catch (err) {
        if (err.status === 409) { c.conflict = true; showConflict(); } else setStatus(`Import failed: ${err.message}`, true);
      }
    };
  }

  if (role === 'owner') bindShareDialog(id, data.shares);
}

/* ---------- sharing dialog (owner only) ---------- */

async function bindShareDialog(id, initialShares) {
  const dlg = document.getElementById('shareDlg');
  let shares = initialShares;
  let candidates = [];
  try { candidates = (await api('GET', '/api/users')).users.filter((u) => u.email !== me.email); } catch { /* optional */ }

  function draw(error = '') {
    dlg.innerHTML = `<h2 style="margin-top:0">Share document</h2>
      <p class="muted">Demo accounts: ${candidates.map((u) => esc(u.email)).join(', ')}</p>
      <div class="shareform">
        <input id="shEmail" type="email" placeholder="Email address" list="shUsers">
        <datalist id="shUsers">${candidates.map((u) => `<option value="${esc(u.email)}">`).join('')}</datalist>
        <select id="shRole"><option value="editor">Can edit</option><option value="viewer">View only</option></select>
        <button id="shAdd" class="primary">Share</button>
      </div>
      <p class="error" role="alert">${esc(error)}</p>
      <div class="sharelist">${shares.length ? shares.map((s) => `<div class="row">
          <span class="who">${esc(s.name)}<br><small class="muted">${esc(s.email)}</small></span>
          <select data-role="${esc(s.email)}">
            <option value="editor" ${s.role === 'editor' ? 'selected' : ''}>Can edit</option>
            <option value="viewer" ${s.role === 'viewer' ? 'selected' : ''}>View only</option></select>
          <button data-rm="${s.user_id}">Remove</button></div>`).join('')
        : '<div class="muted">Not shared with anyone yet.</div>'}</div>
      <div style="text-align:right"><button id="shClose">Done</button></div>`;

    const act = async (fn) => {
      try { shares = (await fn()).shares; if (ctx && ctx.drawAccess) ctx.drawAccess(shares); draw(); }
      catch (e) { draw(e.message); }
    };
    dlg.querySelector('#shAdd').onclick = () => act(() => api('POST', `/api/docs/${id}/share`, {
      email: dlg.querySelector('#shEmail').value, role: dlg.querySelector('#shRole').value }));
    dlg.querySelectorAll('[data-role]').forEach((sel) => {
      sel.onchange = () => act(() => api('POST', `/api/docs/${id}/share`, { email: sel.dataset.role, role: sel.value }));
    });
    dlg.querySelectorAll('[data-rm]').forEach((b) => {
      b.onclick = () => act(() => api('DELETE', `/api/docs/${id}/share/${b.dataset.rm}`));
    });
    dlg.querySelector('#shClose').onclick = () => dlg.close();
  }

  document.getElementById('shareBtn').onclick = () => { draw(); dlg.showModal(); };
}

route();
