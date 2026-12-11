import {createHash} from 'node:crypto';

export function workspaceApiKeyDigest(authorization: readonly string[] | undefined){
  const match=authorization?.length===1&&/^Bearer ([A-Za-z0-9_-]{32,200})$/i.exec(authorization[0]??'');
  if(match)return createHash('sha256').update(match[1]!).digest('hex');
}
