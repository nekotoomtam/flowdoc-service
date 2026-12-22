import { z } from 'zod/v4';

export function editorParentOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return value === url.origin && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)));
  } catch {
    return false;
  }
}

const integrationScope = z.strictObject({
  keyId: z.uuid(),
  workspaceId: z.uuid(),
  parentOrigins: z.array(z.string().max(256).refine(editorParentOrigin)).min(1),
  templateIds: z.array(z.string().min(1).max(128)).min(1)
});

const integration = z.union([
  integrationScope.extend({users: z.record(z.string().min(1).max(128), z.uuid())}),
  integrationScope.extend({mode: z.literal('tag')}),
  // Explicit opt-in for a cutover. Only the current DB mode can launch.
  integrationScope.extend({mode: z.literal('transition'), users: z.record(z.string().min(1).max(128), z.uuid())})
]);

export type EditorEmbedIntegration = z.infer<typeof integration>;

export function readEditorEmbedConfig(value?: string): EditorEmbedIntegration[] | undefined {
  if (!value) return;
  try {
    const rows = z.array(integration).min(1).parse(JSON.parse(value));
    if (new Set(rows.map(row => row.keyId)).size === rows.length) return rows;
  } catch {
    // Report configuration errors without including any configuration values.
  }
  throw new Error('Invalid FLOWDOC_EDITOR_EMBED_INTEGRATIONS');
}
