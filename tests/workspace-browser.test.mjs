import { scryptSync } from 'node:crypto';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const origin = 'https://workspace.example.test:8443';
const host = new URL(origin).host;
const account = { login: 'workspace-test', password: 'fixture-password', salt: 'fixture-salt', keyDigest: 'fixture-digest' };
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
      return { rows: values[0] === account.login ? [{ salt: account.salt, verifier, key_digest: account.keyDigest }] : [] };
    }
    if (statement.includes('SELECT account_id,login') && values[0] === account.keyDigest) {
      return { rows: [{ account_id: 'account-1', login: account.login }] };
    }
    throw new Error('Unexpected fixture query');
  });
  return { query };
}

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

it('does not mount account login on a non-loopback HTTP origin', async () => {
  const app = Fastify();
  app.register(registerWorkspaceBrowser, { pool: fixturePool(), origin: 'http://workspace.example.test', webRoot: '.', editorDist: '.' });
  try {
    await expect(app.ready()).rejects.toThrow('canonical HTTPS origin or loopback HTTP origin');
  } finally {
    await app.close();
  }
});
