import {describe, expect, it} from 'vitest';
import {planFromEvidence} from '../runtime/pdf-import/layout-plan.mjs';
import {interpretPaginationResponse, stagePaginationRequest} from '../runtime/pdf-import/pagination-evidence.mjs';

const options = {model: 'offline-fixture', sourcePageCount: 5};
const word = (id: string, x: number, y: number) => ({id, text: 'PRIVATE-PDF-TEXT', bboxPt: [x, y, x + 8, y + 6]});

function openPage(pageNumber = 2, needsReview = true) {
  const columns = Array.from({length: 3}, (_, index) => ({id: `col${index}`, leftPt: index * 50,
    rightPt: (index + 1) * 50, heading: 'PRIVATE-HEADING', headingTextIds: [[`h${index}`]]}));
  return {id: 'source-page', pageNumber, pageSizePt: [150, 200], regions: [], sourceType: 'pdf_native',
    text: [word('h0', 10, 12), word('h1', 65, 12), word('h2', 110, 12), word('value', 10, 30), word('ambiguous', 10, 70)],
    lines: [{id: 'ruleTop', bboxPt: [0, 10, 150, 10]}, {id: 'ruleUnder', bboxPt: [0, 22, 150, 22]},
      {id: 'ruleBottom', bboxPt: [0, 90, 150, 90]}],
    editableTables: [{id: 'SOURCE-TABLE', regionId: null, basis: 'ruled_heading', bboxPt: [0, 10, 150, needsReview ? 22 : 90],
      observedBodyBoxPt: [0, 22, 150, needsReview ? 36 : 90], columns,
      records: [{id: 'SOURCE-RECORD', cells: [
        {columnId: 'col0', status: 'value', lineTextIds: [['value']]},
        {columnId: 'col1', status: needsReview ? 'unresolved' : 'blank', lineTextIds: []},
        {columnId: 'col2', status: needsReview ? 'unresolved' : 'blank', lineTextIds: []},
      ]}], columnGuides: [{xPt: 50, observedStrokeId: null}, {xPt: 100, observedStrokeId: null}],
      supportStrokeIds: ['ruleTop', 'ruleUnder'],
      bodyEnd: needsReview ? {status: 'unresolved', lineId: null, yPt: null} : {status: 'observed_rule', lineId: 'ruleBottom', yPt: 90},
      reviewTextIds: needsReview ? ['ambiguous'] : [], reviewReasons: needsReview ? ['PRIVATE-RAW-REASON'] : [],
    }]};
}

const stage = (...pages: ReturnType<typeof openPage>[]) => stagePaginationRequest({version: '0.2', documentId: 'PRIVATE-FILE-NAME', pages}, options);
const proposal = (policy: string, targetIds: string[] = [], evidenceIds = targetIds) =>
  ({policy, targetIds, evidenceIds, basis: policy === 'review' ? 'insufficient' : 'inferred', reason: 'Fixture explanation'});
const answer = () => ({formType: 'structured_form', fixedHeader: proposal('repeat_on_continuation', ['p1:t1']),
  flowingRows: proposal('flow_across_pages', ['p1:t1:d1']), bottomContent: proposal('review'), paginationEvidence: 'not_observed',
  unknowns: [{reason: 'Next-page layout has not been tested.', evidenceIds: ['p1:t1']}]});

describe('Pagination staging for editable PDF tables', () => {
  it('allows observed pagination only for cited pages in the same measured continuation',()=>{
    const sheets=[openPage(2,false),openPage(3,false)];
    for(const [index,page] of sheets.entries()){
      const counter={...word('counter',125,2),text:`Page ${index+1} of 2`,sourceType:'pdf_native'};
      page.text.push(counter);
      Object.assign(page,{spacing:{lineMetrics:[{textIds:['counter'],sourceType:'pdf_native',bboxPt:counter.bboxPt,
        lineHeightPt:6,lineHeightBasis:'pdf_text_box',nextTextIds:null,nextBaselineDistancePt:null}],
        cellInsets:[],pageInsets:{content:{insetsPt:{left:1,top:2,right:5,bottom:6},basis:'derived'},rules:null}}});
    }
    const reply={...answer(),paginationEvidence:'observed'};
    const confirmed=stage(...sheets);
    expect(confirmed.mayObservePagination).toBe(true);
    expect(()=>interpretPaginationResponse(confirmed,reply)).toThrow('Invalid pagination response');
    reply.fixedHeader=proposal('repeat_on_continuation',['p1:t1','p2:t1']);
    expect(interpretPaginationResponse(confirmed,reply).paginationEvidence).toBe('observed');
    for(const page of sheets)page.text.at(-1)!.text='Page 1 of 1';
    const independent=stage(...sheets);
    expect(independent.mayObservePagination).toBe(false);
    expect(()=>interpretPaginationResponse(independent,reply)).toThrow('Invalid pagination response');
  });
  it('projects normalized spacing and marks OCR inside a foreground image as weaker evidence', () => {
    const page = openPage(2, false);
    Object.assign(page, {sourceType:'mixed', images:[
      {id:'PRIVATE-BACKGROUND', bboxPt:[0,0,150,200], layer:'background'},
      {id:'PRIVATE-SIGNATURE', bboxPt:[8,68,23,80], layer:'unknown'},
    ], readingOrder:[{id:'PRIVATE-OCR-BLOCK',regionId:null,kind:'unframed_text',textIds:['ambiguous']}],
      spacing:{lineMetrics:[{textIds:['value'],sourceType:'pdf_native',lineHeightPt:6,lineHeightBasis:'pdf_text_box',
        nextTextIds:null,nextBaselineDistancePt:null,nextBaselineDistanceBasis:null},
      {textIds:['ambiguous'],sourceType:'ocr',lineHeightPt:65,lineHeightBasis:'ocr_line_size',
        nextTextIds:null,nextBaselineDistancePt:null,nextBaselineDistanceBasis:null}],
      pageInsets:{content:{insetsPt:{left:8,top:10,right:11,bottom:null},basis:'estimated'},rules:null},cellInsets:[]}});
    Object.assign(page.text[3],{sourceType:'pdf_native'});
    Object.assign(page.text[4],{sourceType:'ocr'});
    const context=stage(page);
    const parsed=JSON.parse(context.request.input);
    expect(context.request.input).not.toMatch(/PRIVATE|ambiguous|assetId/);
    expect(parsed.evidenceVersion).toBe('0.2');
    expect(parsed.pages[0]).toMatchObject({sourceType:'mixed',
      graphics:[{id:'p1:i1',layer:'background'},{id:'p1:i2',layer:'unknown'}],
      spacing:{pageInsets:{content:{insetsPt:{left:8,bottom:null}}},lineMetrics:[
        {sourceType:'pdf_native',lineHeight:{medianPt:6,count:1}}]}});
    expect(parsed.pages[0].blocks[0]).toMatchObject({id:'p1:b1',textSource:'ocr',imageOverlapIds:['p1:i2']});
    expect(context.references.get('p1:i2')).toMatchObject({sourceId:'PRIVATE-SIGNATURE',type:'image'});
  });

  it('keeps known review references as evidence while refusing unknown references', () => {
    const context=stage(openPage(2,false));
    const candidate=answer();
    candidate.flowingRows=proposal('review',['p1:t1:d1'],['p1:t1']);
    const result=interpretPaginationResponse(context,candidate);
    expect(result.decisions.flowingRows).toMatchObject({policy:'review',targets:[],evidence:[
      {sourceId:'SOURCE-TABLE'},{sourceId:'SOURCE-RECORD'}]});
    candidate.flowingRows.targetIds=['not-present'];
    expect(()=>interpretPaginationResponse(context,candidate)).toThrow('Invalid pagination response');
  });

  it('projects table geometry without sending source text, source IDs, or unsupported lower bounds', () => {
    const context = stage(openPage());
    expect(context.status).toBe('staged');
    const input = context.request.input;
    expect(input).not.toMatch(/PRIVATE|SOURCE-|ambiguous|ruleBottom/);
    const [page] = JSON.parse(input).pages;
    expect(page.tables[0]).toMatchObject({id: 'p1:t1', regionId: null, bodyEnd: {status: 'unresolved', yPt: null}, reviewItemCount: 1});
    expect(page.tables[0].columns.map((column: {unresolvedCells: number}) => column.unresolvedCells)).toEqual([0, 1, 1]);
    expect(page.blocks).toContainEqual(expect.objectContaining({id: 'p1:t1:d1', kind: 'table_record', tableId: 'p1:t1'}));
  });

  it('resolves matching source IDs on different pages independently and retains each record', () => {
    const first = openPage(2, false);
    first.text.push(word('second', 10, 60));
    const next = structuredClone(first.editableTables[0].records[0]);
    next.id = 'SECOND-RECORD';
    next.cells[0].lineTextIds = [['second']];
    first.editableTables[0].records.push(next);
    const context = stage(first, openPage(5, false));
    const candidate = answer();
    candidate.flowingRows = proposal('flow_across_pages', ['p1:t1:d1', 'p1:t1:d2', 'p2:t1:d1']);
    const result = interpretPaginationResponse(context, candidate);
    expect(result.decisions.flowingRows.targets).toMatchObject([
      {pageNumber: 2, sourceId: 'SOURCE-RECORD'}, {pageNumber: 2, sourceId: 'SECOND-RECORD'}, {pageNumber: 5, sourceId: 'SOURCE-RECORD'},
    ]);
    expect(() => interpretPaginationResponse(context, {...candidate, paginationEvidence: 'observed'})).toThrow('Invalid pagination response');
  });

  it('keeps local record uncertainty in review even when a reply suggests flowing the record', () => {
    const context = stage(openPage());
    const result = interpretPaginationResponse(context, answer());
    expect(result.status).toBe('review');
    expect(result.decisions.fixedHeader.policy).toBe('repeat_on_continuation');
    expect(result.decisions.flowingRows).toMatchObject({policy: 'review', targets: [], evidence: [{pageNumber: 2, sourceId: 'SOURCE-TABLE'}]});
    expect(() => interpretPaginationResponse(context, {...answer(), fixedHeader: proposal('repeat_on_continuation', ['not-present'])})).toThrow('Invalid pagination response');
  });

  it('preserves a verified lower rule without using overlapping text as a record or footer', () => {
    const page = openPage(3, false);
    page.editableTables[0].reviewTextIds = ['ambiguous'];
    page.editableTables[0].reviewReasons = ['overlapping-source-text'];
    Object.assign(page, {readingOrder: [{id: 'prior-block', regionId: null, kind: 'unframed_text', textIds: ['ambiguous']}]});
    const context = stage(page);
    const [projected] = JSON.parse(context.request.input).pages;
    expect(projected.tables[0].bodyEnd).toEqual({status: 'observed_rule', yPt: 90});
    expect(projected.blocks).toHaveLength(2);
    expect(context.references.has('p1:b1')).toBe(false);
    expect(interpretPaginationResponse(context, answer()).decisions.bottomContent.policy).toBe('review');
  });

  it('includes measured detached material as a non-record target without sending its text', () => {
    const page = openPage(3, false);
    Object.assign(page.editableTables[0], {nonRecordBlocks:[{id:'SOURCE-SUMMARY',textIds:['ambiguous']}]});
    Object.assign(page, {readingOrder:[{id:'prior-block',regionId:null,kind:'unframed_text',textIds:['ambiguous']}]});
    const context = stage(page);
    expect(context.request.input).not.toMatch(/PRIVATE|SOURCE-|ambiguous/);
    const [projected] = JSON.parse(context.request.input).pages;
    expect(projected.tables[0].needsReview).toBe(false);
    expect(projected.blocks.map((block: {kind:string}) => block.kind))
      .toEqual(['table_header','table_record','table_non_record']);
    const candidate = answer();
    candidate.bottomContent = proposal('last_page_only', ['p1:t1:s1']);
    expect(interpretPaginationResponse(context, candidate).decisions.bottomContent.targets)
      .toMatchObject([{pageNumber:3,sourceId:'SOURCE-SUMMARY',kind:'table_non_record'}]);
    candidate.bottomContent = proposal('last_page_only', ['p1:t1:d1']);
    expect(() => interpretPaginationResponse(context,candidate)).toThrow('Invalid pagination response');
  });

  it('uses a validated keep-together decision for one already-unbreakable record', () => {
    const page = openPage(3, false);
    Object.assign(page, {images:[],readingOrder:[]});
    for (const item of page.text) Object.assign(item, {sourceType:'pdf_native',runs:[{text:item.text,styleId:'font1'}]});
    for (const stroke of page.lines) Object.assign(stroke, {sourceType:'pdf_native',style:{basis:'exact'}});
    Object.assign(page.editableTables[0], {nonRecordBlocks:[{id:'SOURCE-SUMMARY',textIds:['ambiguous']}]});
    const candidate = answer();
    candidate.flowingRows = proposal('keep_together', ['p1:t1:d1']);
    candidate.bottomContent = proposal('last_page_only', ['p1:t1:s1']);
    const decision = interpretPaginationResponse(stage(page),candidate);
    const plan = planFromEvidence({version:'0.2',pages:[page],styles:[{id:'font1'}],assets:[]},decision);
    expect(plan).toMatchObject({status:'planned',table:{records:[{sourceId:'SOURCE-RECORD'}],
      summary:[{sourceId:'SOURCE-SUMMARY',policy:'last_page_only'}]}});
  });

  it('rejects missing lower rule references and review text already assigned to a record', () => {
    const wrongRule = openPage(2, false);
    wrongRule.editableTables[0].bodyEnd.lineId = 'ruleTop';
    expect(() => stage(wrongRule)).toThrow('Invalid Import Evidence 0.2');
    const overlap = openPage();
    overlap.editableTables[0].reviewTextIds = ['value'];
    expect(() => stage(overlap)).toThrow('Invalid Import Evidence 0.2');
  });
});
