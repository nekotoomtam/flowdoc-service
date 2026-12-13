import { access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { readEditorEmbedConfig, type EditorEmbedIntegration } from './editor-embed-config.js';

export type WorkspaceBrowserConfig = {
  origin: string;
  webRoot: string;
  editorDist: string;
  sessionCookieSuffix?: string;
  embed?: EditorEmbedIntegration[];
};

export async function readWorkspaceConfig(env: NodeJS.ProcessEnv): Promise<WorkspaceBrowserConfig | undefined> {
  const surface = env.FLOWDOC_HTTP_SURFACE ?? 'internal';
  if (surface === 'internal') return;
  if (surface !== 'workspace') throw new Error('Invalid FLOWDOC_HTTP_SURFACE');

  const origin = new URL(env.FLOWDOC_WORKSPACE_ORIGIN ?? '');
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname);
  if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash ||
      (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback))) {
    throw new Error('Workspace requires an HTTPS origin or a loopback HTTP origin');
  }
  const sessionCookieSuffix = env.FLOWDOC_WORKSPACE_SESSION_COOKIE_SUFFIX;
  if (sessionCookieSuffix !== undefined &&
      (origin.protocol !== 'https:' || !/^[a-z0-9]{1,32}$/u.test(sessionCookieSuffix))) {
    throw new Error('FLOWDOC_WORKSPACE_SESSION_COOKIE_SUFFIX requires HTTPS and 1–32 lowercase letters or digits');
  }

  if (!env.FLOWDOC_WORKSPACE_WEB_ROOT || !env.FLOWDOC_WORKSPACE_EDITOR_DIST) {
    throw new Error('Workspace web root and Editor distribution are required');
  }
  const webRoot = resolve(env.FLOWDOC_WORKSPACE_WEB_ROOT);
  const editorDist = resolve(env.FLOWDOC_WORKSPACE_EDITOR_DIST);
  await Promise.all([
    ...['personal-login.html', 'personal.js', 'app.css', 'permission-history.mjs',
      'team-tag-removal.js', 'company-offboarding.js'].map(file => access(join(webRoot, file))),
    ...['library.html', 'phase1-editor.html', 'ui-colors.css', 'font-300.ttf', 'font-400.ttf']
      .map(file => access(join(editorDist, file))),
  ]);
  const embed = readEditorEmbedConfig(env.FLOWDOC_EDITOR_EMBED_INTEGRATIONS);
  return { origin: origin.origin, webRoot, editorDist,
    ...(sessionCookieSuffix ? { sessionCookieSuffix } : {}), ...(embed ? { embed } : {}) };
}

export async function mountWorkspaceBrowser(app: FastifyInstance, pool: Pool, config: WorkspaceBrowserConfig) {
  // The bundled permission routes read this switch before registering and when resolving permissions.
  process.env.PERMISSION_DOCUMENT_SCOPES = '1';
  const moduleUrl = new URL('../../trials/permission/workspace-browser.mjs', import.meta.url).href;
  const { registerWorkspaceBrowser } = await import(moduleUrl) as {
    registerWorkspaceBrowser: (app: FastifyInstance, options: WorkspaceBrowserConfig & { pool: Pool }) => Promise<void>;
  };
  await registerWorkspaceBrowser(app, { ...config, pool });
  const {registerWorkspaceEmbedReviews}=await import('./editor-embed-reviews.js');
  await registerWorkspaceEmbedReviews(app,pool);
}
