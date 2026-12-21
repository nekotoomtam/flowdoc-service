import { scryptSync } from 'node:crypto';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const origin = 'https://workspace.example.test:8443';
const host = new URL(origin).host;
const account = { login: 'workspace-test', password: 'fixture-password', salt: 'fixture-salt', keyDigest: 'fixture-digest',
  id: 'b91aa8cd-235a-4290-a64a-d8154eea62f8' };
let registerWorkspaceBrowser;

beforeAll(async () => {
  vi.stubEnv('PERMISSION_DOCUMENT_SCOPES', '1');
  ({ registerWorkspaceBrowser } = await import('../trials/permission/workspace-browser.mjs'));
});
afterAll(() => vi.unstubAllEnvs());

function fixturePool() {
  const verifier = scryptSync(account.password, account.salt, 32);
  const query = vi.fn(async (statement, values) => {
    if (statement.includes('FROM perm_web_accounts WHERE pwa_login=$1')) {
      return { rows: values[0] === account.login ? [{ salt: account.salt, verifier, key_digest: account.keyDigest, account_id: account.id }] : [] };
    }
    if (statement.includes('SELECT account_id,login') && values[0] === account.keyDigest) {
      return { rows: [{ account_id: account.id, login: account.login }] };
    }
    throw new Error('Unexpected fixture query');
  });
  return { query };
}

it('advertises delegated team access separately from ownership and checks it again on roster access', async () => {
  const app = Fastify();
  const pool = fixturePool();
  try {
    app.register(registerWorkspaceBrowser, { pool, origin, webRoot: '.', editorDist: '.' });
    const login = await app.inject({ method: 'POST', url: '/login', headers: { host, origin },
      payload: { login: account.login, password: account.password } });
    expect(login.statusCode).toBe(204);
    const headers = { host, cookie: login.headers['set-cookie'].split(';', 1)[0] };
    const get = url => app.inject({ url, headers });
    let delegated = false;
    pool.query.mockImplementation(async (sql, params) => {
      expect(params).toEqual([account.keyDigest]);
      if (sql.includes('WITH sources AS')) return { rows: [{ company: 'own', isOwner: true }] };
      if (sql.includes('AS assigned_tags_customer')) {
        return { rows: [{ workspace_id: 'personal', assigned_tags_customer: delegated ? 'customer' : null }] };
      }
      if (sql.includes('FROM perm_assignments')) {
        return { rows: delegated ? [{ customer: 'customer', items: [] }] : [] };
      }
      throw new Error('Unexpected fixture query');
    });
    const initial = (await get('/api/workspaces')).json();
    expect(initial.items).toContainEqual({ kind: 'company', company: 'own', isOwner: true });
    expect(initial).not.toHaveProperty('assignedTagsCustomer');
    expect((await get('/management/assigned-tags')).statusCode).toBe(403);
    delegated = true;
    expect((await get('/api/workspaces')).json().assignedTagsCustomer).toBe('customer');
    expect((await get('/management/assigned-tags')).json()).toEqual({ customer: 'customer', items: [] });
    delegated = false;
    expect((await get('/management/assigned-tags')).statusCode).toBe(403);
  } finally { await app.close(); }
});

it('isolates the authenticated browser surface and protects Workspace sessions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flowdoc-workspace-browser-'));
  const appScript = join(root, 'personal.js');
  const app = Fastify();
  const pool = fixturePool();
  try {
    await writeFile(appScript, 'export const bundled = true;');
    app.register(registerWorkspaceBrowser, { pool, origin, webRoot: root, editorDist: root });
    app.get('/outside-browser-plugin', () => ({ ok: true }));
    await app.ready();

    expect(app.hasRoute({ method: 'GET', url: '/api/workspaces' })).toBe(true);
    expect(app.hasRoute({ method: 'GET', url: '/api/workspaces/:workspaceId/api-keys' })).toBe(true);
    expect(app.hasRoute({ method: 'GET', url: '/guide/openapi.json' })).toBe(true);
    expect(app.hasRoute({ method: 'POST', url: '/jobs' })).toBe(false);

    const outside = await app.inject({ url: '/outside-browser-plugin', headers: { host: 'different.example.test' } });
    expect(outside.statusCode).toBe(200);
    const script = await app.inject({ url: '/app.js', headers: { host } });
    expect(script.statusCode).toBe(200);
    expect(script.body).toBe('export const bundled = true;');
    expect((await app.inject({ url: '/api/workspaces', headers: { host } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/workspaces', headers: { host: 'different.example.test' } })).statusCode).toBe(403);

    const login = {
      method: 'POST', url: '/login', payload: { login: account.login, password: account.password },
    };
    expect((await app.inject({ ...login, headers: { host, origin: 'https://different.example.test' } })).statusCode).toBe(403);
    expect(pool.query).not.toHaveBeenCalled();
    const signedIn = await app.inject({ ...login, headers: { host, origin } });
    expect(signedIn.statusCode).toBe(204);
    expect(signedIn.headers['set-cookie']).toMatch(/^__Host-flowdoc-workspace=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=1800; Secure$/);
    const session = signedIn.headers['set-cookie'].split(';', 1)[0];
    const self = await app.inject({ url: '/api/personal/me', headers: { host, cookie: session } });
    expect(self.statusCode).toBe(200);
    expect(self.json()).toEqual({ login: account.login });

    const guide = await app.inject({ url: '/guide.html?company=A', headers: { host } });
    expect(guide.statusCode).toBe(302);
    expect(guide.headers.location).toBe('/');
    expect(guide.headers['set-cookie']).toMatch(/; Secure$/);
    const pendingGuide = guide.headers['set-cookie'].split(';', 1)[0];
    const library = await app.inject({ url: '/library.html', headers: { host, cookie: `${session}; ${pendingGuide}` } });
    expect(library.headers.location).toBe('/guide.html?company=A');
    expect(library.headers['set-cookie']).toMatch(/Max-Age=0; Secure$/);

    const logout = await app.inject({ method: 'POST', url: '/logout', headers: { host, origin, cookie: session } });
    expect(logout.statusCode).toBe(204);
    expect(logout.headers['set-cookie']).toHaveLength(2);
    expect((await app.inject({ url: '/api/personal/me', headers: { host, cookie: session } })).statusCode).toBe(401);

    const forcedLogin = { ...login, payload: { ...login.payload, password: 'wrong' }, headers: { host, origin } };
    for (let attempt = 0; attempt < 9; attempt++) expect((await app.inject(forcedLogin)).statusCode).toBe(401);
    const throttled = await app.inject(forcedLogin);
    expect(throttled.statusCode).toBe(429);
    expect(Number(throttled.headers['retry-after'])).toBeGreaterThan(0);
  } finally {
    await app.close();
    await unlink(appScript).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(root);
  }
});

it('keeps Workspace sessions separate on two HTTPS ports when a suffix is configured', async () => {
  const qa = Fastify();
  const live = Fastify();
  const liveOrigin = 'https://workspace.example.test:5000';
  const liveHost = new URL(liveOrigin).host;
  const config = { webRoot: '.', editorDist: '.' };
  const login = { method: 'POST', url: '/login', payload: { login: account.login, password: account.password } };
  try {
    qa.register(registerWorkspaceBrowser, { ...config, pool: fixturePool(), origin });
    live.register(registerWorkspaceBrowser, { ...config, pool: fixturePool(), origin: liveOrigin, sessionCookieSuffix: '5000' });
    const qaLogin = await qa.inject({ ...login, headers: { host, origin } });
    const liveLogin = await live.inject({ ...login, headers: { host: liveHost, origin: liveOrigin } });
    expect(qaLogin.statusCode).toBe(204);
    expect(liveLogin.statusCode).toBe(204);
    expect(liveLogin.headers['set-cookie']).toMatch(/^__Host-flowdoc-workspace-5000=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=1800; Secure$/);
    const qaCookie = qaLogin.headers['set-cookie'].split(';', 1)[0];
    const liveCookie = liveLogin.headers['set-cookie'].split(';', 1)[0];
    const combined = `${qaCookie}; ${liveCookie}`;
    const whoAmI = '/api/personal/me';
    expect((await live.inject({ url: whoAmI, headers: { host: liveHost, cookie: qaCookie } })).statusCode).toBe(401);
    expect((await qa.inject({ url: whoAmI, headers: { host, cookie: liveCookie } })).statusCode).toBe(401);
    expect((await live.inject({ url: whoAmI, headers: { host: liveHost, cookie: combined } })).statusCode).toBe(200);
    const guide = await live.inject({ url: '/guide.html?company=A', headers: { host: liveHost } });
    expect(guide.headers['set-cookie']).toMatch(/^__Host-flowdoc-workspace-5000_guide=/);
    const signout = await live.inject({ method: 'POST', url: '/logout',
      headers: { host: liveHost, origin: liveOrigin, cookie: combined } });
    expect(signout.statusCode).toBe(204);
    expect(signout.headers['set-cookie']).toEqual([
      '__Host-flowdoc-workspace-5000=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure',
      '__Host-flowdoc-workspace-5000_guide=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure',
    ]);
    expect((await qa.inject({ url: whoAmI, headers: { host, cookie: combined } })).statusCode).toBe(200);
    expect((await live.inject({ url: whoAmI, headers: { host: liveHost, cookie: combined } })).statusCode).toBe(401);
  } finally {
    await Promise.all([qa.close(), live.close()]);
  }
});

it('does not mount account login on a non-loopback HTTP origin', async () => {
  const app = Fastify();
  app.register(registerWorkspaceBrowser, { pool: fixturePool(), origin: 'http://workspace.example.test', webRoot: '.', editorDist: '.' });
  try {
    await expect(app.ready()).rejects.toThrow('canonical HTTPS origin or loopback HTTP origin');
  } finally {
    await app.close();
  }
});

it('binds Editor retry to the account that opened the page', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flowdoc-editor-session-'));
  const editor = join(root, 'phase1-editor.html');
  const app = Fastify();
  try {
    await writeFile(editor, '<html><head></head><body></body></html>');
    app.register(registerWorkspaceBrowser, { pool: fixturePool(), origin, webRoot: root, editorDist: root });
    const login = { method: 'POST', url: '/login', payload: { login: account.login, password: account.password } };
    const expected = { 'x-flowdoc-editor-account': account.id };
    const changed = { 'x-flowdoc-editor-account': '33ef87fb-b941-4fb3-aaca-ad175f92adf2' };
    const wrong = await app.inject({ ...login, headers: { host, origin, ...changed } });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.headers).not.toHaveProperty('set-cookie');
    const accepted = await app.inject({ ...login, headers: { host, origin, ...expected } });
    expect(accepted.statusCode).toBe(204);
    const cookie = accepted.headers['set-cookie'].split(';', 1)[0];
    const page = await app.inject({ url: '/phase1-editor.html?new=1', headers: { host, cookie } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('name="flowdoc-editor-account" content="' + account.id + '"');
    expect(page.body).toContain('name="flowdoc-editor-login" content="' + account.login + '"');
    const routes = ['/api/editor-phase1/drafts/draft/structure', '/api/companies/space/drafts/draft/structure'];
    for (const url of routes) {
      const denied = await app.inject({ method: 'PUT', url, payload: {}, headers: { host, origin, cookie, ...changed } });
      expect(denied.statusCode).toBe(401);
    }
  } finally {
    await app.close();
    await unlink(editor).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(root);
  }
});
