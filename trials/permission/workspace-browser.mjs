import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { registerCompanySpaces } from './company-spaces.mjs';
import { registerGuide } from './guide.mjs';
import { registerLibrary } from './personal-library.mjs';
import { registerTagManagement } from './tag-management.mjs';
import { registerWorkspaceApiKeys } from './workspace-api-keys.mjs';

const derive = promisify(scrypt);
const digest = value => createHash('sha256').update(value).digest('hex');
const SESSION_MAX_AGE = 30 * 60;
const LOGIN_WINDOW_MS = 60_000;
const readMethods = new Set(['GET', 'HEAD']);
const anonymousReads = new Set(['/app.css', '/app.js', '/ui-colors.css']);
const tokenPattern = /^[a-f0-9]{64}$/;

function getCookie(request, name) {
  const prefix = `${name}=`;
  return (request.headers.cookie ?? '').split(';')
    .map(value => value.trimStart())
    .find(value => value.startsWith(prefix))
    ?.slice(prefix.length);
}

function browserOrigin(value) {
  const url = new URL(value);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) {
    throw new Error('Workspace browser requires a canonical HTTPS origin or loopback HTTP origin.');
  }
  return url;
}

export async function registerWorkspaceBrowser(app, { pool, origin, webRoot, editorDist, sessionCookieSuffix, embed }) {
  if (process.env.PERMISSION_DOCUMENT_SCOPES !== '1' || !webRoot || !editorDist) {
    throw new Error('Workspace browser requires document scopes and bundled browser assets.');
  }
  const canonical = browserOrigin(origin);
  const secure = canonical.protocol === 'https:';
  const sessionCookie = secure
    ? '__Host-flowdoc-workspace' + (sessionCookieSuffix ? '-' + sessionCookieSuffix : '')
    : 'flowdoc_workspace_' + (canonical.port || '80');
  const guideCookie = sessionCookie + '_guide';
  const cookie = (name, value, age) => `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`;
  const sessions = new Map();
  const attemptsByIp = new Map();
  const attemptsByClientLogin = new Map();
  let loginWindowEnd = 0;
  let pendingLogins = 0;

  function allowLogin(ip, login, now) {
    if (now >= loginWindowEnd) {
      attemptsByIp.clear();
      attemptsByClientLogin.clear();
      loginWindowEnd = now + LOGIN_WINDOW_MS;
    }
    const byIp = attemptsByIp.get(ip) ?? 0;
    const clientLogin = digest(`${ip}\0${login}`);
    const byLogin = attemptsByClientLogin.get(clientLogin) ?? 0;
    if (pendingLogins >= 8 || byIp >= 40 || byLogin >= 10) return false;
    attemptsByIp.set(ip, byIp + 1);
    attemptsByClientLogin.set(clientLogin, byLogin + 1);
    return true;
  }

  function sessionId(request) {
    const token = getCookie(request, sessionCookie);
    return token && tokenPattern.test(token) ? digest(token) : null;
  }

  app.decorateRequest('webDigest', null);
  app.addHook('onRequest', async (request, reply) => {
    const pathname = request.url.split('?', 1)[0];
    const read = readMethods.has(request.method);
    const workerScript = /^\/assets\/preview-layout-worker-[\w-]+\.js$/.test(pathname);
    const paper = pathname === '/phase1-editor.html' && request.query?.view === 'paper';
    reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; worker-src 'self' blob:; "
        + "script-src 'self'" + (workerScript ? " 'wasm-unsafe-eval'" : '') + '; frame-ancestors '
        + (paper ? "'self'" : "'none'") + "; object-src 'none'; form-action 'self'; base-uri 'none'");

    if (request.headers.host !== canonical.host || (!read && request.headers.origin !== canonical.origin)) {
      return reply.code(403).send();
    }
    const embedAsset = embed?.length && (['/font-300.ttf','/font-400.ttf','/flowdoc-sample.png'].includes(pathname) ||
      /^\/(?:assets|wasm|worker-engine)\/[A-Za-z0-9._-]+$/.test(pathname));
    if ((read && (anonymousReads.has(pathname) || embedAsset)) ||
        (request.method === 'POST' && pathname === '/login')) return;

    const id = sessionId(request);
    const session = sessions.get(id);
    if (!session || session.until <= Date.now()) {
      if (session) sessions.delete(id);
      if (read && pathname === '/') return;
      if (request.method === 'GET' && pathname === '/guide.html') {
        const company = typeof request.query?.company === 'string' ? request.query.company.slice(0, 80) : '';
        return reply.header('Set-Cookie', cookie(guideCookie, encodeURIComponent(company), 300)).redirect('/');
      }
      if (read && !paper && (pathname === '/library.html' || pathname === '/phase1-editor.html')) {
        return reply.redirect('/?' + new URLSearchParams({ returnTo: request.url }));
      }
      if (read && pathname.endsWith('.html')) return reply.redirect('/');
      return reply.code(401).send();
    }

    request.webDigest = session.digest;
    const pendingGuide = getCookie(request, guideCookie);
    if (pathname === '/library.html' && pendingGuide !== undefined) {
      let company = '';
      try { company = decodeURIComponent(pendingGuide); } catch {}
      const search = company ? `?${new URLSearchParams({ company })}` : '';
      return reply.header('Set-Cookie', cookie(guideCookie, '', 0)).redirect('/guide.html' + search);
    }
    if (pathname === '/') return reply.redirect('/library.html?phase1=1');
  });

  app.post('/login', async (request, reply) => {
    const { login, password } = request.body ?? {};
    if (typeof login !== 'string' || !login || login.length > 256 ||
        typeof password !== 'string' || password.length > 256) return reply.code(401).send();
    const now = Date.now();
    if (!allowLogin(request.ip, login, now)) {
      return reply.header('Retry-After', Math.max(1, Math.ceil((loginWindowEnd - now) / 1000))).code(429).send();
    }
    pendingLogins++;
    try {
      const { rows: [account] } = await pool.query(
        'SELECT pwa_salt AS salt,pwa_verifier AS verifier,pwa_key_digest AS key_digest,pwa_account_id AS account_id FROM perm_web_accounts WHERE pwa_login=$1', [login]);
      const proof = await derive(password, account?.salt ?? 'unavailable-account', 32);
      const verifier = account?.verifier;
      const expected = request.headers['x-flowdoc-editor-account'];
      if (!Buffer.isBuffer(verifier) || verifier.length !== proof.length || !timingSafeEqual(verifier, proof) ||
          (expected !== undefined && expected !== account.account_id)) {
        return reply.code(401).send();
      }
      const issued = Date.now();
      for (const [id, session] of sessions) if (session.until <= issued) sessions.delete(id);
      sessions.delete(sessionId(request));
      const secret = randomBytes(32).toString('hex');
      sessions.set(digest(secret), { digest: account.key_digest, until: issued + SESSION_MAX_AGE * 1000 });
      return reply.header('Set-Cookie', cookie(sessionCookie, secret, SESSION_MAX_AGE)).code(204).send();
    } finally {
      pendingLogins--;
    }
  });

  app.post('/logout', async (request, reply) => {
    sessions.delete(sessionId(request));
    return reply.header('Set-Cookie', [cookie(sessionCookie, '', 0), cookie(guideCookie, '', 0)]).code(204).send();
  });
  app.addHook('onClose', async () => sessions.clear());

  await registerLibrary(app, pool, { webRoot, editorDist });
  registerCompanySpaces(app, pool);
  registerWorkspaceApiKeys(app, pool, embed);
  registerTagManagement(app, pool, request => request.webDigest);
  registerGuide(app, pool, canonical.origin, { sharedTheme: true });
}
