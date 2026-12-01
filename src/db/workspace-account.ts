import { createHash, randomBytes, scrypt } from 'node:crypto';
import { open } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { Pool } from 'pg';
import { transaction } from './connection.js';
import { OperationError } from '../errors.js';

const derive = promisify(scrypt);
const provider = 'system:flowdoc-web-identities';

export async function createWorkspaceAccount(pool: Pool, inputLogin: string, passwordFile: string) {
  const login = inputLogin.normalize('NFC');
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N}_.@+-]{0,79}$/u.test(login)) {
    throw new OperationError('INVALID_ARGUMENT', 'login', 'Enter a valid account login');
  }
  let password: string;
  try {
    const file = await open(passwordFile, 'r');
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 1024) throw new Error();
      const buffer = Buffer.alloc(1025);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead === buffer.length) throw new Error();
      password = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead)).replace(/\r?\n$/, '');
    } finally {
      await file.close();
    }
  } catch {
    throw new OperationError('INPUT_UNAVAILABLE', 'passwordFile', 'Password file could not be read');
  }
  if (password.length < 12 || password.length > 256 || /[\r\n\0]/.test(password)) {
    throw new OperationError('INVALID_ARGUMENT', 'passwordFile', 'Use one password of 12 to 256 characters');
  }
  const salt = randomBytes(16).toString('hex');
  const verifier = await derive(password, salt, 32);
  const digest = createHash('sha256').update(randomBytes(32)).digest('hex');
  return transaction(pool, async client => {
    // This legacy identity provider has neither browser workspace membership nor document grants.
    await client.query(`INSERT INTO workspaces(ws_legacy_workspace_key,ws_kind,ws_display_name)
      VALUES ($1,'company','FlowDoc web identities') ON CONFLICT(ws_legacy_workspace_key) DO NOTHING`, [provider]);
    const existing = await client.query('SELECT 1 FROM perm_web_accounts WHERE pwa_login=$1', [login]);
    if (existing.rowCount) throw new OperationError('CONFLICT', 'login', 'Account login already exists');
    const member = await client.query(`INSERT INTO perm_members(pm_provider,pm_actor)
      VALUES ($1,$2) ON CONFLICT DO NOTHING`, [provider, login]);
    if (!member.rowCount) throw new OperationError('CONFLICT', 'login', 'Account login already exists');
    await client.query(`INSERT INTO perm_keys(pk_digest,pk_actor,pk_provider,pk_customer,pk_allow_edit)
      VALUES ($1,$2,$3,$3,false)`, [digest, login, provider]);
    const { rows: [account] } = await client.query<{ accountId: string }>(`INSERT INTO
      perm_web_accounts(pwa_login,pwa_salt,pwa_verifier,pwa_key_digest)
      VALUES ($1,$2,$3,$4) RETURNING pwa_account_id AS "accountId"`, [login, salt, verifier, digest]);
    if (!account) throw new Error('Account creation failed');
    return { login, accountId: account.accountId };
  });
}
