import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

// Personal authoring requires the same Core in the browser and the export service.
export async function personalBodyColumnsReady(dist,previewReady,env=process.env){
  return !!(await personalLayoutCapabilities(dist,previewReady,env));
}

export async function personalLayoutCapabilities(dist,previewReady,env=process.env){
  if(env.FLOWDOC_PERSONAL_BODY_COLUMNS!=='1'||env.PERMISSION_DOCUMENT_SCOPES!=='1')return false;
  try{
    const [service,worker]=await Promise.all([
      readFile(new URL('../../vendor/manifest.json',import.meta.url),'utf8').then(JSON.parse),
      readFile(join(dist,'worker-engine','manifest.json'),'utf8').then(JSON.parse),
    ]);
    if(service.capabilities?.bodyColumns!==1||!/^[a-f0-9]{40}$/.test(service.sourceCommit)||
      worker.coreCommit!==service.sourceCommit||worker.coreVersion!==service.version||!await previewReady())return false;
    return {
      tablePosition:service.capabilities.tableOffsetRatio===1,
      columnTables:service.capabilities.bodyColumnTables===1,
    };
  }catch{
    return false;
  }
}
