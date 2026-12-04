import {copyFile,mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {migrate} from '../../dist/db/migrate.js';

const migrations=new URL('../../migrations/',import.meta.url);
export const standalonePermissionBaseline='054_workspace_api_restore_regrant.sql';

export async function migrateThrough(pool,lastMigration){
  // Stage the unchanged migrations whose table names the historical fixtures use.
  const directory=await mkdtemp(join(tmpdir(),'flowdoc-permission-bootstrap-'));
  try {
    const names=(await readdir(migrations)).filter(
      name=>/^\d{3}_[a-zA-Z0-9_-]+\.sql$/.test(name)&&name<=lastMigration).sort();
    if(names.at(-1)!==lastMigration) throw Error('Missing permission lab base migration');
    await Promise.all(names.map(name=>copyFile(new URL(name,migrations),join(directory,name))));
    return await migrate(pool,directory);
  } finally {
    await rm(directory,{force:true,recursive:true});
  }
}
