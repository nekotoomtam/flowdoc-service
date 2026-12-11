import {createHash, randomUUID} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
import {describe, expect, it, vi} from 'vitest';
import {registerCompanyImport} from '../trials/permission/company-import.mjs';

const upload = Buffer.from('%PDF-1.7 fixture');
const documentId = createHash('sha256').update(upload).digest('hex');
const pages = [2, 5];

function sourcePage(pageNumber: number, unknownEnd: boolean) {
  const text = Array.from({length: 4}, (_, i) => ({id: `word-${i}`, text: 'PRIVATE', bboxPt: [i % 3 * 50 + 1, i === 3 ? 35 : 20, i % 3 * 50 + 9, i === 3 ? 40 : 25]}));
  const rules = [10, 30, 90].map((y, i) => ({id: `line-${i}`, bboxPt: [0, y, 150, y]}));
  return {id: 'page', sourceType: 'pdf_native', pageNumber, pageSizePt: [150, 100], text, lines: rules, regions: [],
    editableTables: [{id: 'table', regionId: null, basis: 'ruled_heading', bboxPt: [0, 10, 150, unknownEnd ? 30 : 90],
      observedBodyBoxPt: [0, 30, 150, unknownEnd ? 40 : 90],
      supportStrokeIds: ['line-0', 'line-1'], reviewTextIds: [], reviewReasons: [],
      bodyEnd: unknownEnd ? {status: 'unresolved', lineId: null, yPt: null} : {status: 'observed_rule', lineId: 'line-2', yPt: 90},
      columns: [0, 1, 2].map(i => ({id: `column-${i}`, leftPt: i * 50, rightPt: (i + 1) * 50, headingTextIds: [[`word-${i}`]]})),
      records: [{id: 'record', cells: [0, 1, 2].map(i => ({columnId: `column-${i}`,
        status: i === 0 ? 'value' : 'blank', lineTextIds: i === 0 ? [['word-3']] : []}))}],
    }]};
}

async function exercise(caseName: 'needs-review' | 'unsupported' | 'available-layout' | 'wrong-file' | 'wrong-pages') {
  const app = Fastify();
  const pool = {query: vi.fn(async (_sql: string, values: string[]) => {
    expect(values).toHaveLength(2);
    return {rowCount: values[0] === 'company-A' && ['alice', 'another-owner'].includes(values[1]) ? 1 : 0};
  })};
  let revealPrepMode;
  const generateDraft = vi.fn(() => {throw Error('no external generator in evidence mode');});
  app.addHook('onRequest', async request => {Object.assign(request, {webDigest: request.headers['x-test-account']});});
  registerCompanyImport(app, pool, {evidenceV02: true, workerReady: async () => true, generateDraft,
    async prepareDocument(dir: string, selection: string, _signal: AbortSignal, common: boolean) {
      revealPrepMode = common;
      expect(selection).toBe('2,5');
      const target = join(dir, 'prepared');
      await mkdir(target);
      await writeFile(join(target, 'prepared.json'), JSON.stringify({sourcePageCount: 5, selectedPages: pages, evidenceV02: {version: '0.2'}}));
      await writeFile(join(target, 'evidence-v02.json'), JSON.stringify({version: '0.2',
        documentId: caseName === 'wrong-file' ? 'stale' : documentId,
        pages: pages.map((page, index) => {
          const value = sourcePage(caseName === 'wrong-pages' && index === 0 ? 3 : page, caseName === 'needs-review' && index === 1);
          return caseName === 'unsupported' ? {...value, editableTables: []} : value;
        })}));
    }});
  const route = '/api/companies/company-A/pdf-import/' + randomUUID();
  const call = (method: 'POST' | 'GET' | 'DELETE', account = 'alice') => app.inject({method, url: route,
    headers: {'x-test-account': account, ...(method === 'POST' ? {'content-type': 'application/pdf', 'x-selected-pages': '2,5'} : {})},
    ...(method === 'POST' ? {payload: upload} : {})});
  try {
    expect((await call('POST')).statusCode).toBe(202);
    let result: {stage: string} = {stage: 'prepare'};
    for (let i = 0; i < 100 && result.stage === 'prepare'; i++) {
      await delay(10);
      result = (await call('GET')).json();
    }
    expect(revealPrepMode).toBe(true);
    expect(generateDraft).not.toHaveBeenCalled();
    expect((await call('GET', 'outsider')).statusCode).toBe(403);
    expect((await call('GET', 'another-owner')).statusCode).toBe(404);
    expect((await call('DELETE')).statusCode).toBe(409);
    expect((await call('POST')).json()).toEqual(result);
    return result;
  } finally {
    await app.close();
  }
}

describe('Company PDF Import using normalized evidence', {timeout: 15000}, () => {
  it('shows only affected source pages as review and never invokes external generation', async () => {
    expect(await exercise('needs-review')).toEqual({stage: 'review', code: 'layout-needs-review', pageNumbers: [5]});
  });
  it('distinguishes no layout evidence from a valid layout without a connected composer', async () => {
    expect(await exercise('unsupported')).toEqual({stage: 'review', code: 'layout-evidence-insufficient', pageNumbers: [2, 5]});
    expect(await exercise('available-layout')).toEqual({stage: 'review', code: 'draft-composition-unavailable', pageNumbers: [2, 5]});
  });
  it.each(['wrong-file', 'wrong-pages'] as const)('rejects evidence from the wrong source: %s', async scenario => {
    expect(await exercise(scenario)).toMatchObject({stage: 'failed', at: 'prepare'});
  });
});
