import type {BlockedWorker} from '../workers/contracts.js';
import {workerError} from '../workers/contracts.js';
import {artifactSpec,validateReceipt,DOCX_MAX_BYTES,type ArtifactReceipt} from './artifact.js';
import type {OutputFormat} from './output-format.js';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { transaction } from '../db/connection.js';
import { quotaLock, taskError } from './quota.js';
import { workspaceSize, clearWorkspace, groupStopped } from './workspace.js';
import {taskReadBudget} from './read-cache-budget.js';
import type { createTaskIntake } from './intake.js';
type Context = Awaited<ReturnType<typeof createTaskIntake>>['processingContext'];
export interface GenerationSummary {
    version: 1;
    scope: 'expanded-image-nodes';
    imagePlacementCount: number;
    normalizedOmittedPlacementCount: number;
    preparationOmittedPlacementCount: number;
    omittedPlacementCount: number;
    findingCount: number;
    formatOmissionCount: number;
    completeness: 'complete' | 'partial';
}
export interface TaskRenderReceipt {
    outputFormat: OutputFormat;
    mediaType: string;
    summary: GenerationSummary;
    output: string;
    receipt: ArtifactReceipt;
    warnings: any[];
    warningCount: number;
}
export function fontWorkspaceBound(snapshot: any) {
    const fonts = 4 + new Set(snapshot.bindings.map((b: any) => [b.releaseId, b.weight, b.style].join(':'))).size;
    const licenses = snapshot.bindings.reduce((n: number, b: any) => n + b.licenses.length, 0);
    const fileBytes = Math.max(10 * 1048576, 1048576 + fonts * 65536 * 8), fileCount = fonts * 3 + licenses + 1;
    return { fileBytes, fileCount, bytes: fileBytes * fileCount };
}
/** One owned process group; only the parent publishes/account files, one 64KiB IPC write at a time. */
export async function renderTask(c: Context, row: any, template: any, snapshot: any, signal: AbortSignal): Promise<TaskRenderReceipt> {
    const launcher=c.workerLauncher;
    if(!launcher&&process.env.FLOWDOC_WORKER_ISOLATION==='required')throw workerError('WORKER_TASK_LAUNCHER_REQUIRED');
    if(launcher&&(!c.ownership?.isReady()||!Number.isInteger(c.ownership.fenceFd)))throw taskError('TASK_OWNER_UNAVAILABLE');
    if (process.platform !== 'linux')
        throw taskError('TASK_RUNTIME_UNAVAILABLE');
    signal.throwIfAborted();
    const { pool, files, repo } = c, p = row.resource_policy, bound = fontWorkspaceBound(snapshot), workspace = await files.workspace(row.id);
    // The shared coordinator allows active groups to progress until its global
    // emergency action; two independent decode pause gates can deadlock together.
    const globalGuard=c.resources.holds('worker:'+row.id,'worker')&&p.memoryPauseBytes===c.resources.memoryLimits.pauseBytes&&p.memoryStopBytes===c.resources.memoryLimits.stopBytes;
    await clearWorkspace(workspace);
    const used = Number((await pool.query('SELECT trr_storage_used_bytes AS storage_used_bytes FROM task_resource_reservations WHERE trr_task_id=$1', [row.id])).rows[0].storage_used_bytes);
    await repo.reserve(row.id, used + bound.bytes + 64 * 1048576, row.lease_token);
    const raw = (await pool.query('SELECT tf_id AS id,tf_checksum AS checksum,tf_storage_key AS storage_key,tf_logical_path AS logical_path FROM task_files WHERE tf_task_id=$1 AND tf_state=\'received\' AND tf_role=\'original_image\'', [row.id])).rows;
    const sources = await Promise.all(raw.map(async (f) => ({ ...f, path: await files.path(f.storage_key) })));
    const normalized = (await pool.query('SELECT tf_storage_key AS storage_key FROM task_files WHERE tf_id=$1 AND tf_task_id=$2 AND tf_state=\'received\'', [row.normalized_file_id, row.id])).rows[0];
    if (!normalized)
        throw taskError('INPUT_INTEGRITY');
    const env = { ...process.env, ...(c.ownership?{FLOWDOC_TASK_FENCE:c.ownership.directory,FLOWDOC_TASK_RUNTIME:c.ownership.runtimeId,PYTHON_EXECUTABLE:fileURLToPath(new URL('../../runtime/python/task_python.py',import.meta.url))}:{}), NODE_CHANNEL_FD: '3', NODE_CHANNEL_SERIALIZATION_MODE: 'advanced', TMPDIR: workspace, PYTHONDONTWRITEBYTECODE: '1' };
    const readGrant = await taskReadBudget.acquire(row.id,signal);
    let child:ReturnType<typeof spawn>,handle:BlockedWorker|undefined;
    try {if(launcher){handle=await launcher.spawnBlocked({kind:'task-render',deadlineAt:Date.now()+Math.min(p.processMs,Math.max(1,Number(row.remaining)||p.processMs)),signal,fenceFd:c.ownership!.fenceFd,fileBytes:bound.fileBytes,env:{FLOWDOC_TASK_FENCE:c.ownership!.directory,FLOWDOC_TASK_RUNTIME:c.ownership!.runtimeId,PYTHON_EXECUTABLE:fileURLToPath(new URL('../../runtime/python/task_python.py',import.meta.url)),TMPDIR:workspace}});child=handle.child;}else child = spawn(process.env.PYTHON_EXECUTABLE ?? 'python', [fileURLToPath(new URL('../../runtime/python/task_launcher.py', import.meta.url)), String(bound.fileBytes), process.execPath, fileURLToPath(new URL('./render-child.js', import.meta.url))], { env, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc',...(c.ownership?[c.ownership.fenceFd]:[])], serialization: 'advanced' });}
    catch(e){if((e as any)?.code!=='WORKER_STOP_UNCONFIRMED')readGrant.release();throw e;}
    let closed = false, failed: unknown, completion: TaskRenderReceipt | undefined, handling = false, chain = Promise.resolve(), workspaceBytes = 0, workspaceClosed = false, preparationFindings = 0, preparationOmitted = 0;
    const handles = new Map<string, {
        handle: FileHandle;
        kind: string;
        size: number;
        hash: ReturnType<typeof createHash>;
        fileId?: string;
    }>(), sealed = new Map<string, {
        key: string;
        byteLength: number;
        sha256: string;
    }>();
    let stopUnknown:unknown;let unknownResolve!:()=>void,cancelResolve!:()=>void;const unknownStop=new Promise<void>(r=>unknownResolve=r),cancelled=new Promise<void>(r=>cancelResolve=r);
    const kill = () => {
        if(handle){void handle.stop('task limit/error').catch(e=>{stopUnknown=e;unknownResolve();});return;}
        if (!closed && child.pid)
            try {
                process.kill(-child.pid, 'SIGKILL');
            }
            catch { }
    };
    const abort = () => {
        cancelResolve();
        send({ type: 'abort', code: (signal.reason as any)?.code ?? 'WORKER_INTERRUPTED' });
    };
    function send(message:any){
        if(!child.connected||(handle&&handle.state!=='started'))return;
        try{child.send(message,error=>{if(error){failed??=taskError('RENDER_FAILED');kill();}});}
        catch{failed??=taskError('RENDER_FAILED');kill();}
    }
    const stop = async () => {
        if(handle){await handle.stop('task stop');return;}
        abort();
        if (!closed) {
            const timer = setTimeout(kill, p.stopMs);
            await closure;
            clearTimeout(timer);
        }
    };
    const closure = new Promise<void>(resolve => {
        child.once('error', () => { failed ??= taskError('RENDER_FAILED'); });
        child.once('close', (code) => {
            closed = true;
            if (code !== 0 && !completion && !failed)
                failed = taskError('RENDER_FAILED');
            resolve();
        });
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted)
        abort();
    const writeUsed = async (delta: number) => transaction(pool, async (client) => {
        await quotaLock(client);
        const current = await repo.row(client, row.id);
        repo.live(current);
        if (current.lease_token !== row.lease_token || current.stop_requested_at)
            throw taskError('WORKER_INTERRUPTED');
        await client.query('UPDATE task_resource_reservations SET trr_storage_used_bytes=trr_storage_used_bytes+$2,trr_updated_at=now() WHERE trr_task_id=$1', [row.id, delta]);
    });
    async function operation(m: any) {
        signal.throwIfAborted();
        if (!m || !Number.isSafeInteger(m.id) || typeof m.op !== 'string')
            throw taskError('INVALID_DATA');
        if(m.op==='reader-closed'){readGrant.release();return null;}
        if (m.op === 'decode') {
            while (!globalGuard&&await groupMemory(child.pid!) >= p.memoryPauseBytes) {
                signal.throwIfAborted();
                if (closed || failed)
                    throw failed ?? taskError('WORKER_INTERRUPTED');
                await new Promise(r => setTimeout(r, 50));
            }
            return null;
        }
        if (m.op === 'open') {
            if (!['prepared', 'output'].includes(m.kind) || m.kind === 'output' && !workspaceClosed || handles.size + sealed.size > 4001)
                throw taskError('LIMIT_EXCEEDED');
            const id = randomUUID(), key = row.id + '/' + m.kind + '/' + id + '.bin.part';
            const h = { handle: await files.open(key), kind: m.kind, size: 0, hash: createHash('sha256'), ...(m.kind === 'prepared' ? { fileId: id } : {}) };
            handles.set(key, h);
            if (h.fileId)
                await pool.query("INSERT INTO task_files(tf_id,tf_task_id,tf_role,tf_logical_path,tf_part_order,tf_media_type,tf_storage_key,tf_state) SELECT $1,$2,'prepared_image','',coalesce(max(tf_part_order),0)+1,'application/octet-stream',$3,'receiving' FROM task_files WHERE tf_task_id=$2", [id, row.id, key]);
            return { key };
        }
        if (m.op === 'write') {
            const h = handles.get(m.key);
            if (!h || !Buffer.isBuffer(m.chunk) || m.chunk.length > 65536 || h.size + m.chunk.length > (h.kind === 'output' ? (row.output_format==='docx'?(p.docxBytes??DOCX_MAX_BYTES):p.pdfBytes) : p.imageBytes))
                throw taskError('LIMIT_EXCEEDED');
            const q = (await pool.query('SELECT trr_storage_used_bytes AS storage_used_bytes FROM task_resource_reservations WHERE trr_task_id=$1', [row.id])).rows[0];
            await repo.reserve(row.id, Number(q.storage_used_bytes) + m.chunk.length + (workspaceClosed ? 0 : bound.bytes), row.lease_token);
            await h.handle.writeFile(m.chunk);
            h.size += m.chunk.length;
            h.hash.update(m.chunk);
            await writeUsed(m.chunk.length);
            if (h.fileId)
                await pool.query('UPDATE task_files SET tf_stored_bytes=$2,tf_received_bytes=$2 WHERE tf_id=$1', [h.fileId, h.size]);
            return null;
        }
        if (m.op === 'seal') {
            const h = handles.get(m.key);
            if (!h || h.size < 1)
                throw taskError('INVALID_DATA');
            await h.handle.sync();
            await h.handle.close();
            handles.delete(m.key);
            const key = await files.publish(m.key), ref = { key, byteLength: h.size, sha256: h.hash.digest('hex') };
            sealed.set(key, ref);
            if (h.fileId)
                await pool.query("UPDATE task_files SET tf_state='received',tf_storage_key=$2,tf_checksum=$3,tf_published_at=clock_timestamp() WHERE tf_id=$1", [h.fileId, key, ref.sha256]);
            return ref;
        }
        if (m.op === 'path') {
            if (!sealed.has(m.key))
                throw taskError('INPUT_INTEGRITY');
            return files.path(m.key);
        }
        if (m.op === 'workspaceSealed') {
            if (workspaceClosed)
                throw taskError('INVALID_DATA');
            workspaceBytes = await workspaceSize(workspace);
            if (workspaceBytes > bound.bytes)
                throw taskError('STORAGE_IO');
            await writeUsed(workspaceBytes);
            workspaceClosed = true;
            return null;
        }
        if (m.op === 'finding') {
            if (m.code !== 'IMAGE_UNUSABLE' || !(m.sectionId === null || typeof m.sectionId === 'string' && Buffer.byteLength(m.sectionId) <= 256) || typeof m.pointer !== 'string' || !m.pointer.startsWith('/') || Buffer.byteLength(m.pointer) > 2048 || !Number.isSafeInteger(m.affectedPlacementCount) || m.affectedPlacementCount < 1 || preparationOmitted + m.affectedPlacementCount > 10000 || !m.detail || m.detail.stage !== 'preparation' || Buffer.byteLength(JSON.stringify(m.detail)) > 32768)
                throw taskError('INVALID_DATA');
            await transaction(pool, async (client) => {
                const r = await repo.row(client, row.id); repo.live(r);
                const findingId=randomUUID();
                await client.query("INSERT INTO task_findings(tfd_id,tfd_task_id,tfd_sequence,tfd_code,tfd_section_id,tfd_pointer,tfd_affected_placement_count,tfd_detail) SELECT $1,$2,coalesce(max(tfd_sequence),0)+1,$3,$4,$5,$6,$7 FROM task_findings WHERE tfd_task_id=$2 HAVING count(*)<$8", [findingId, row.id, m.code, m.sectionId, m.pointer, m.affectedPlacementCount, JSON.stringify(m.detail),p.findingDetails]);
                // Keep observed totals even if detail retention is capped or no completion follows.
                await client.query("INSERT INTO task_events(te_task_id,te_sequence,te_event_key,te_event_type,te_previous_state,te_new_state,te_actor,te_detail) SELECT $1,coalesce(max(te_sequence),0)+1,$2,'preparation-finding',$3,$3,$4,$5 FROM task_events WHERE te_task_id=$1",[row.id,'preparation-finding:'+findingId,r.status,r.created_by_principal,JSON.stringify({version:1,findingCount:preparationFindings+1,omittedPlacementCount:preparationOmitted+m.affectedPlacementCount})]);
            });
            preparationFindings++;
            preparationOmitted += m.affectedPlacementCount;
            return null;
        }
        if (m.op === 'failed')
            throw taskError(typeof m.code === 'string' && /^[A-Z_]+$/.test(m.code) ? m.code : 'RENDER_FAILED');
        if (m.op === 'complete') {
            if (completion || handles.size || JSON.stringify(m).length > 131072 || !Array.isArray(m.warnings) || m.warnings.length > 100)
                throw taskError('INVALID_DATA');
            const ref = sealed.get(m.output.replace(/\.part$/, ''));
            if (!ref || ref.sha256 !== m.receipt?.sha256 || ref.byteLength !== m.receipt?.byteLength || m.outputFormat !== row.output_format)
                throw taskError('STORAGE_IO');
            validateReceipt(row.output_format,m.receipt,row.output_format==='docx'?(p.docxBytes??DOCX_MAX_BYTES):p.pdfBytes);
            const summary = m.summary;
            if (!summary || summary.version !== 1 || summary.scope !== 'expanded-image-nodes' || !['complete', 'partial'].includes(summary.completeness) || ['imagePlacementCount', 'normalizedOmittedPlacementCount', 'preparationOmittedPlacementCount', 'omittedPlacementCount', 'findingCount', 'formatOmissionCount'].some(k => !Number.isSafeInteger(summary[k]) || summary[k] < 0 || summary[k] > 10000) || summary.findingCount !== preparationFindings || summary.preparationOmittedPlacementCount !== preparationOmitted || summary.omittedPlacementCount !== summary.normalizedOmittedPlacementCount + preparationOmitted || summary.omittedPlacementCount > summary.imagePlacementCount || summary.omittedPlacementCount && summary.completeness !== 'partial' || Buffer.byteLength(JSON.stringify(summary)) > 8192)
                throw taskError('INVALID_DATA');
            completion = { outputFormat:row.output_format,mediaType:artifactSpec(row.output_format).mediaType,summary, output: ref.key, receipt: { byteLength: ref.byteLength, sha256: ref.sha256, pageCount: m.receipt.pageCount,mediaType:m.receipt.mediaType,...(row.output_format==='docx'?{fieldRefresh:m.receipt.fieldRefresh,wordVerified:m.receipt.wordVerified,buffered:m.receipt.buffered}:{}) }, warnings: m.warnings, warningCount: m.warningCount };
            return null;
        }
        throw taskError('INVALID_DATA');
    }
    child.on('message', (m: any) => {
        if (handling) {
            failed = taskError('LIMIT_EXCEEDED');
            kill();
            return;
        }
        handling = true;
        chain = chain.then(async () => {
            try {
                const value = await operation(m);
                send({ ack: m.id, value });
            }
            catch (e) {
                failed = e;
                send({ ack: m.id, error: (e as any)?.code ?? 'STORAGE_IO' });
                kill();
            }
            finally {
                handling = false;
            }
        });
    });
    let checking = false;
    const memory = setInterval(() => {
        if (checking || closed || globalGuard)
            return;
        checking = true;
        void groupMemory(child.pid!).then(n => {
            if (n >= p.memoryStopBytes) {
                failed = taskError('MEMORY_LIMIT');
                kill();
            }
        }).catch(() => { failed = taskError('WORKER_INTERRUPTED'); kill(); }).finally(() => { checking = false; });
    }, 100);
    try {
        if (!child.pid)
            throw taskError('TASK_RUNTIME_UNAVAILABLE');
        await c.ownership?.trackChild(child.pid);
        await pool.query('UPDATE tasks SET task_child_pid=$2,task_child_host=$3 WHERE task_id=$1', [row.id, child.pid, hostname()]);
        signal.throwIfAborted();
        if(handle){await handle.bind();signal.throwIfAborted();await handle.start();signal.throwIfAborted();}
        send({ type: 'init', input: { normalizationVersion:row.normalization_version,outputFormat:row.output_format,taskId:row.id,readCacheBytes:readGrant.cacheBytes,fieldIndexBytes:readGrant.indexBytes,recordReuseBytes:readGrant.recordBytes,path: await files.path(normalized.storage_key), digest: row.normalized_digest, template, templateFingerprint: row.template_pin.fingerprint, core: { version: row.normalization_summary.coreVersion, sha256: row.normalization_summary.coreSha256 }, fontSnapshot: snapshot, fontRoot: process.env.FONT_STORAGE_DIR ?? 'staging/fonts', workspace, sources, policy: p } });
        await Promise.race([closure, cancelled,unknownStop]);
        if(stopUnknown)throw stopUnknown;
        if (signal.aborted)
            await stop();
        await closure;
        await chain;
        signal.throwIfAborted();
        if (failed)
            throw failed;
        if (!completion)
            throw taskError('RENDER_FAILED');
        await transaction(pool, async (client) => { await quotaLock(client); const r = await repo.row(client, row.id); repo.live(r); if (r.lease_token !== row.lease_token || r.lease_due || r.stop_requested_at || r.generation_summary)
            throw taskError('WORKER_INTERRUPTED'); await client.query('UPDATE tasks SET task_generation_summary=$2,task_updated_at=now() WHERE task_id=$1', [row.id, JSON.stringify(completion!.summary)]); });
        return completion;
    }
    finally {
        clearInterval(memory);
        signal.removeEventListener('abort', abort);
        // Placement owner confirms the entire cgroup and direct-child reap first.
        // Unknown stop deliberately leaves owner tracking, reader credit and scratch.
        if(handle)await handle.stop('task cleanup');
        else if (!closed)await stop();
        await chain;
        for (const h of handles.values())
            try {
                await h.handle.close();
            }
            catch { }
        // Group close is required before releasing its scratch promise, including failed Python descendants.
        if (!handle && child.pid && !await groupStopped(child.pid, hostname(), hostname())) {
            try {
                process.kill(-child.pid, 'SIGKILL');
            }
            catch { }
            const end = Date.now() + p.stopMs;
            while (!await groupStopped(child.pid, hostname(), hostname())) {
                if (Date.now() >= end)
                    throw taskError('WORKER_STOP_UNCONFIRMED');
                await new Promise(r => setTimeout(r, 20));
            }
        }
        if(child.pid)await c.ownership?.untrackChild(child.pid);
        readGrant.release();
        await clearWorkspace(workspace);
        if (workspaceBytes)
            await pool.query('UPDATE task_resource_reservations SET trr_storage_used_bytes=trr_storage_used_bytes-$2 WHERE trr_task_id=$1', [row.id, workspaceBytes]);
        await pool.query('UPDATE tasks SET task_child_pid=NULL,task_child_host=NULL WHERE task_id=$1', [row.id]);
    }
}
async function groupMemory(child: number) {
    let total = process.memoryUsage().rss;
    for (const id of await readdir('/proc')) {
        if (!/^\d+$/.test(id))
            continue;
        try {
            const stat = await readFile('/proc/' + id + '/stat', 'utf8'), fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
            if (Number(fields[2]) !== child)
                continue;
            const status = await readFile('/proc/' + id + '/status', 'utf8');
            total += Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] ?? 0) * 1024;
        }
        catch (e) {
            if ((e as any)?.code !== 'ENOENT' && (e as any)?.code !== 'ESRCH')
                throw e;
        }
    }
    return total;
}
