import { z } from 'zod/v4';

export function editorParentOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    // Each value is also emitted as ONE CSP host source. URL parsing alone accepts
    // wildcard hosts and some CSP separators. Only canonical hosts can enter the header.
    const dns = url.hostname.split('.').every(label =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label));
    const ipv6 = /^\[[a-f0-9:]+\]$/u.test(url.hostname);
    return (dns || ipv6) && value === url.origin && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)));
  } catch {
    return false;
  }
}

const integrationScope = z.strictObject({
  keyId: z.uuid(),
  workspaceId: z.uuid(),
  // Existing server-managed integrations keep their site restriction until delegated.
  ownerManagedOrigins: z.boolean().optional(),
  parentOrigins: z.array(z.string().max(256).refine(editorParentOrigin)),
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
    // A delegated key may be provisioned before the first site exists. It starts closed.
    if (rows.some(row => !row.ownerManagedOrigins && !row.parentOrigins.length)) throw new Error();
    if (new Set(rows.map(row => row.keyId)).size === rows.length) return rows;
  } catch {
    // Report configuration errors without including any configuration values.
  }
  throw new Error('Invalid FLOWDOC_EDITOR_EMBED_INTEGRATIONS');
}

export type EditorOriginRow = {
  originMode: 'closed'|'open';
  origins: string[]|null;
  originRevision: number;
};

export function editorOriginPolicy(integration: EditorEmbedIntegration, key: EditorOriginRow) {
  const editable = integration.ownerManagedOrigins === true;
  return {
    editable,
    revision: key.originRevision,
    mode: editable ? key.originMode : 'closed' as const,
    origins: editable ? key.origins ?? integration.parentOrigins : integration.parentOrigins
  };
}
