'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp, sanitizeHtml, markdownToHtml, htmlToMarkdown } = require('../server');

let server, base;
before(async () => {
  ({ server } = createApp(':memory:', { seedDocs: false }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

// tiny cookie-aware client, one per simulated user
function client() {
  let cookie = '';
  return async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* non-JSON */ }
    return { status: res.status, data, text, headers: res.headers };
  };
}

async function login(email) {
  const c = client();
  const r = await c('POST', '/api/login', { email });
  assert.equal(r.status, 200);
  return c;
}

test('requires sign-in', async () => {
  const r = await client()('GET', '/api/docs');
  assert.equal(r.status, 401);
});

test('create, rename, edit and reopen a document (formatting preserved)', async () => {
  const alice = await login('alice@example.com');
  const { data: created } = await alice('POST', '/api/docs', {});
  const html = '<h1>Title</h1><p><strong>bold</strong> <em>it</em> <u>un</u></p><ul><li>a</li></ul>';
  const put = await alice('PUT', `/api/docs/${created.id}`, { title: 'Renamed', content: html, baseVersion: 1 });
  assert.equal(put.status, 200);
  assert.equal(put.data.version, 2);
  const got = await alice('GET', `/api/docs/${created.id}`);
  assert.equal(got.data.doc.title, 'Renamed');
  assert.equal(got.data.doc.content, html);
  assert.equal(got.data.role, 'owner');
});

test('stored content is sanitized (XSS)', () => {
  const dirty = '<p onclick="x()">hi</p><script>alert(1)</script><img src=x onerror=alert(1)><b>ok</b>';
  assert.equal(sanitizeHtml(dirty), '<p>hi</p><b>ok</b>');
});

test('validation: bad title, bad JSON, stale version', async () => {
  const alice = await login('alice@example.com');
  const { data } = await alice('POST', '/api/docs', {});
  assert.equal((await alice('PUT', `/api/docs/${data.id}`, { title: '   ' })).status, 400);
  assert.equal((await alice('PUT', `/api/docs/${data.id}`, { content: 5 })).status, 400);
  await alice('PUT', `/api/docs/${data.id}`, { content: '<p>v2</p>', baseVersion: 1 });
  assert.equal((await alice('PUT', `/api/docs/${data.id}`, { content: '<p>stale</p>', baseVersion: 1 })).status, 409);
});

test('sharing: no access by default, viewer is read-only, editor can edit, owner revokes', async () => {
  const alice = await login('alice@example.com');
  const bob = await login('bob@example.com');
  const { data } = await alice('POST', '/api/docs', { title: 'Shared doc' });
  const id = data.id;

  assert.equal((await bob('GET', `/api/docs/${id}`)).status, 404); // not shared yet

  assert.equal((await bob('POST', `/api/docs/${id}/share`, { email: 'carol@example.com', role: 'editor' })).status, 404); // non-owner can't share

  const shared = await alice('POST', `/api/docs/${id}/share`, { email: 'bob@example.com', role: 'viewer' });
  assert.equal(shared.status, 200);
  assert.equal(shared.data.shares[0].role, 'viewer');

  const list = await bob('GET', '/api/docs');
  const row = list.data.shared.find((d) => d.id === id);
  assert.equal(row.role, 'viewer');
  assert.equal(row.owner_name, 'Alice Johnson');
  assert.equal(list.data.owned.find((d) => d.id === id), undefined); // owned vs shared are distinct

  assert.equal((await bob('PUT', `/api/docs/${id}`, { content: '<p>nope</p>' })).status, 403);
  assert.equal((await bob('DELETE', `/api/docs/${id}`)).status, 403);

  await alice('POST', `/api/docs/${id}/share`, { email: 'bob@example.com', role: 'editor' }); // upgrade
  assert.equal((await bob('PUT', `/api/docs/${id}`, { content: '<p>bob was here</p>' })).status, 200);

  await alice('DELETE', `/api/docs/${id}/share/${shared.data.shares[0].user_id}`);
  assert.equal((await bob('GET', `/api/docs/${id}`)).status, 404);
});

test('share validation: unknown user, bad role, self', async () => {
  const alice = await login('alice@example.com');
  const { data } = await alice('POST', '/api/docs', {});
  const url = `/api/docs/${data.id}/share`;
  assert.equal((await alice('POST', url, { email: 'nobody@example.com', role: 'viewer' })).status, 404);
  assert.equal((await alice('POST', url, { email: 'bob@example.com', role: 'admin' })).status, 400);
  assert.equal((await alice('POST', url, { email: 'alice@example.com', role: 'viewer' })).status, 400);
});

test('upload: .md becomes an editable formatted document; unsupported types are rejected', async () => {
  const alice = await login('alice@example.com');
  const md = '# Plan\n\nSome **bold** text.\n\n- one\n- two\n\n1. first\n2. second\n';
  const up = await alice('POST', '/api/upload', { filename: 'plan.md', text: md });
  assert.equal(up.status, 201);
  const got = await alice('GET', `/api/docs/${up.data.id}`);
  assert.equal(got.data.doc.title, 'plan');
  assert.equal(got.data.doc.content, '<h1>Plan</h1><p>Some <strong>bold</strong> text.</p><ul><li>one</li><li>two</li></ul><ol><li>first</li><li>second</li></ol>');

  assert.equal((await alice('POST', '/api/upload', { filename: 'evil.exe', text: 'x' })).status, 400);
  assert.equal((await alice('POST', '/api/upload', { filename: 'a.txt', text: 'a\u0000b' })).status, 400);
  const txt = await alice('POST', '/api/upload', { filename: 'n.txt', text: '<script>x</script>\nline2\n\npara 2' });
  const doc = await alice('GET', `/api/docs/${txt.data.id}`);
  assert.equal(doc.data.doc.content, '<p>&lt;script&gt;x&lt;/script&gt;<br>line2</p><p>para 2</p>');
});

test('markdown converter escapes HTML', () => {
  assert.equal(markdownToHtml('<b>x</b>'), '<p>&lt;b&gt;x&lt;/b&gt;</p>');
});

test('empty blocks are kept editable and odd upload filenames get a safe title', async () => {
  assert.equal(sanitizeHtml('<p></p><ul><li></li></ul>'), '<p><br></p><ul><li><br></li></ul>');
  const alice = await login('alice@example.com');
  const up = await alice('POST', '/api/upload', { filename: '   .txt', text: 'hello' });
  assert.equal(up.status, 201);
  const got = await alice('GET', `/api/docs/${up.data.id}`);
  assert.equal(got.data.doc.title, 'Imported document');
});

test('htmlToMarkdown converts the supported formatting', () => {
  const html = '<h1>T</h1><p><strong>b</strong> <em>i</em> <u>u</u> a*b</p><ul><li>a</li><li>b</li></ul><ol><li>one</li><li>two</li></ol>';
  assert.equal(htmlToMarkdown(html), '# T\n\n**b** *i* <u>u</u> a\\*b\n\n- a\n- b\n\n1. one\n2. two\n');
});

test('export: any role can download Markdown, strangers cannot', async () => {
  const alice = await login('alice@example.com');
  const bob = await login('bob@example.com');
  const carol = await login('carol@example.com');
  const { data } = await alice('POST', '/api/docs', { title: 'My: Report/1' });
  await alice('PUT', `/api/docs/${data.id}`, { content: '<h2>Hi</h2><p>text</p>' });
  await alice('POST', `/api/docs/${data.id}/share`, { email: 'bob@example.com', role: 'viewer' });
  const mine = await alice('GET', `/api/docs/${data.id}/export`);
  assert.equal(mine.status, 200);
  assert.match(mine.headers.get('content-type'), /text\/markdown/);
  assert.match(mine.headers.get('content-disposition'), /attachment; filename="My Report1\.md"/);
  assert.equal(mine.text, '## Hi\n\ntext\n');
  assert.equal((await bob('GET', `/api/docs/${data.id}/export`)).status, 200); // viewer
  assert.equal((await carol('GET', `/api/docs/${data.id}/export`)).status, 404); // no access
});

test('presence: collaborators see each other, never themselves, strangers are refused', async () => {
  const alice = await login('alice@example.com');
  const bob = await login('bob@example.com');
  const carol = await login('carol@example.com');
  const { data } = await alice('POST', '/api/docs', {});
  const url = `/api/docs/${data.id}/presence`;
  await alice('POST', `/api/docs/${data.id}/share`, { email: 'bob@example.com', role: 'editor' });

  const first = await alice('POST', url, { typing: false });
  assert.deepEqual(first.data.viewers, []); // alone
  const b = await bob('POST', url, { typing: true });
  assert.equal(b.data.viewers.length, 1);
  assert.equal(b.data.viewers[0].name, 'Alice Johnson');
  assert.equal(b.data.viewers[0].typing, false);
  const a2 = await alice('POST', url, { typing: false });
  assert.deepEqual(a2.data.viewers.map((v) => [v.name, v.typing]), [['Bob Smith', true]]);
  assert.equal((await carol('POST', url, {})).status, 404);
});

test('import a file into an existing document: appends, respects roles and versions', async () => {
  const alice = await login('alice@example.com');
  const bob = await login('bob@example.com');
  const { data: { id } } = await alice('POST', '/api/docs', {});
  await alice('PUT', `/api/docs/${id}`, { content: '<p>Existing draft</p>', baseVersion: 1 });
  await alice('POST', `/api/docs/${id}/share`, { email: 'bob@example.com', role: 'viewer' });

  const ok = await alice('POST', `/api/docs/${id}/import`, { filename: 'notes.md', text: '## Added\n- one', baseVersion: 2 });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.version, 3);
  assert.match(ok.data.content, /^<p>Existing draft<\/p><h2>Added<\/h2><ul><li>one<\/li><\/ul>/);

  const stale = await alice('POST', `/api/docs/${id}/import`, { filename: 'a.txt', text: 'x', baseVersion: 2 });
  assert.equal(stale.status, 409);
  const badType = await alice('POST', `/api/docs/${id}/import`, { filename: 'a.pdf', text: 'x' });
  assert.equal(badType.status, 400);
  const viewer = await bob('POST', `/api/docs/${id}/import`, { filename: 'a.txt', text: 'x' });
  assert.equal(viewer.status, 403);
});

test('collaborators see who has access, can leave, and lose access when the owner deletes', async () => {
  const alice = await login('alice@example.com');
  const bob = await login('bob@example.com');
  const carol = await login('carol@example.com');
  const { data: { id } } = await alice('POST', '/api/docs', { title: 'Team plan' });
  await alice('POST', `/api/docs/${id}/share`, { email: 'bob@example.com', role: 'editor' });
  const s = await alice('POST', `/api/docs/${id}/share`, { email: 'carol@example.com', role: 'viewer' });
  const carolId = s.data.shares.find((x) => x.email === 'carol@example.com').user_id;

  const asBob = await bob('GET', `/api/docs/${id}`);
  assert.deepEqual(asBob.data.shares.map((x) => x.email).sort(), ['bob@example.com', 'carol@example.com']);

  // Bob cannot remove Carol, but Carol can remove herself
  assert.equal((await bob('DELETE', `/api/docs/${id}/share/${carolId}`)).status, 403);
  assert.equal((await carol('DELETE', `/api/docs/${id}/share/${carolId}`)).status, 200);
  assert.equal((await carol('GET', `/api/docs/${id}`)).status, 404);
  assert.ok(!(await carol('GET', '/api/docs')).data.shared.some((d) => d.id === id));

  // Owner deletes: Bob loses access and the doc leaves his list
  assert.ok((await bob('GET', '/api/docs')).data.shared.some((d) => d.id === id));
  assert.equal((await alice('DELETE', `/api/docs/${id}`)).status, 200);
  assert.equal((await bob('GET', `/api/docs/${id}`)).status, 404);
  assert.ok(!(await bob('GET', '/api/docs')).data.shared.some((d) => d.id === id));
});

test('logout ends the session; cross-site writes are refused; health check is public', async () => {
  const alice = await login('alice@example.com');
  assert.equal((await alice('POST', '/api/logout')).status, 200);
  assert.equal((await alice('GET', '/api/docs')).status, 401);

  const cookie = await (async () => { const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":"bob@example.com"}' }); return r.headers.get('set-cookie').split(';')[0]; })();
  const cross = await fetch(base + '/api/docs', {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie, origin: 'https://evil.example' }, body: '{}',
  });
  assert.equal(cross.status, 403);
  const same = await fetch(base + '/api/docs', {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie, origin: base }, body: '{}',
  });
  assert.equal(same.status, 201);

  const health = await fetch(base + '/healthz');
  assert.equal(health.status, 200);
});
