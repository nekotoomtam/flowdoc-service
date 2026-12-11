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
