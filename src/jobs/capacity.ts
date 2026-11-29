import {generationJobsRead} from './column-projection.js';
import type {PoolClient} from 'pg';
import {OperationError} from '../errors.js';
import {validateMaxOutstanding} from './config.js';

/** Call inside the insertion transaction, after any upload-session lock.
 * This admission lock is distinct from the lifetime processor lock60430404.
 * All new-job paths hold it until COMMIT; replaying an existing job needs no slot.
 */
export async function reserveJobCapacity(client:PoolClient,maxOutstanding:number):Promise<void> {
 validateMaxOutstanding(maxOutstanding);
 await client.query('SELECT pg_advisory_xact_lock(60430405)');
 await checkJobCapacity(client,maxOutstanding);
}
/** Early rejection only; the insertion transaction must still reserve capacity. */
export async function checkJobCapacity(client:Pick<PoolClient,'query'>,maxOutstanding:number):Promise<void>{
 validateMaxOutstanding(maxOutstanding);
 const result=await client.query<{count:string}>(`SELECT
 (SELECT count(*) FROM ${generationJobsRead} AS generation_jobs WHERE status IN ('queued','running')) +
 (SELECT count(*) FROM task_resource_reservations r WHERE r.trr_queue_slot_held AND NOT EXISTS
  (SELECT 1 FROM ${generationJobsRead} j WHERE j.task_id=r.trr_task_id AND j.status IN ('queued','running'))) AS count`);
 if(Number(result.rows[0]!.count)>=maxOutstanding)
  throw new OperationError('QUEUE_FULL','job','Job queue is full; no new job was accepted. Try again later');
}
