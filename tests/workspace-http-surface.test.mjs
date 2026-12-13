import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createServer } from '../dist/http/server.js';
import { readWorkspaceConfig } from '../dist/http/workspace-mode.js';

test('rejects insecure remote browser origins and unknown HTTP surfaces', async () => {
  await expect(readWorkspaceConfig({ FLOWDOC_HTTP_SURFACE: 'both' })).rejects.toThrow(/HTTP_SURFACE/);
  await expect(readWorkspaceConfig({
    FLOWDOC_HTTP_SURFACE: 'workspace',
    FLOWDOC_WORKSPACE_ORIGIN: 'http://partner.example',
  })).rejects.toThrow(/HTTPS/);
});

test('validates the optional HTTPS Workspace session cookie suffix', async () => {
  const origin = 'https://workspace.example.test:5000';
  const config = { FLOWDOC_HTTP_SURFACE: 'workspace', FLOWDOC_WORKSPACE_ORIGIN: origin };
  for (const suffix of ['', 'Mixed', 'name; Secure', '5000\n', 'x'.repeat(33)]) {
    await expect(readWorkspaceConfig({ ...config, FLOWDOC_WORKSPACE_SESSION_COOKIE_SUFFIX: suffix }))
      .rejects.toThrow(/FLOWDOC_WORKSPACE_SESSION_COOKIE_SUFFIX/);
  }
  await expect(readWorkspaceConfig({ ...config, FLOWDOC_WORKSPACE_ORIGIN: 'http://127.0.0.1:5000',
    FLOWDOC_WORKSPACE_SESSION_COOKIE_SUFFIX: '5000',
  })).rejects.toThrow(/FLOWDOC_WORKSPACE_SESSION_COOKIE_SUFFIX/);

  const root = await mkdtemp(join(tmpdir(), 'flowdoc-workspace-cookie-config-'));
  try {
    const assets = ['personal-login.html', 'personal.js', 'app.css', 'permission-history.mjs',
      'team-tag-removal.js', 'company-offboarding.js', 'library.html', 'phase1-editor.html',
      'ui-colors.css', 'font-300.ttf', 'font-400.ttf'];
    await Promise.all(assets.map(file => writeFile(join(root, file), '')));
    const configWithAssets = { ...config, FLOWDOC_WORKSPACE_WEB_ROOT: root, FLOWDOC_WORKSPACE_EDITOR_DIST: root };
    const defaultConfig = { origin, webRoot: root, editorDist: root };
    await expect(readWorkspaceConfig(configWithAssets)).resolves.toEqual(defaultConfig);
    await expect(readWorkspaceConfig({ ...configWithAssets, FLOWDOC_WORKSPACE_SESSION_COOKIE_SUFFIX: '5000' }))
      .resolves.toEqual({ ...defaultConfig, sessionCookieSuffix: '5000' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Workspace HTTP surface mounts browser and partner APIs without internal routes', async () => {
  const app = createServer({
    pool: { query: async (sql) => {
      expect(sql).toBe('SELECT 1');
      return { rowCount: 1 };
    } },
    outputs: {},
    isReady: () => true,
    workspace: {
      origin: 'http://127.0.0.1:5491',
      webRoot: '.',
      editorDist: '.',
    },
  });
  try {
    await app.ready();
    expect(app.hasRoute({ method: 'POST', url: '/login' })).toBe(true);
    expect(app.hasRoute({ method: 'GET', url: '/guide.html' })).toBe(true);
    expect(app.hasRoute({ method: 'GET', url: '/flowdoc/v1/context' })).toBe(false);
    expect((await app.inject('/flowdoc/v1/context')).statusCode).toBe(404);
    expect(app.hasRoute({ method: 'POST', url: '/api/workspaces/:workspaceId/api-keys/:keyId/verify' })).toBe(true);
    expect(app.hasRoute({ method: 'GET', url: '/templates/:docKey/contract' })).toBe(false);
    for (const [method, url] of [['POST', '/jobs'], ['POST', '/uploads'], ['POST', '/documents']]) {
      expect(app.hasRoute({ method, url })).toBe(false);
      expect((await app.inject({ method, url })).statusCode).toBe(404);
    }
    expect((await app.inject({ url: '/health' })).statusCode).toBe(200);
  } finally {
    await app.close();
  }
});
