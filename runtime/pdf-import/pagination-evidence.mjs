import {createHash} from 'node:crypto';
import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {observeSourcePageBands} from './source-page-bands.mjs';

const policies = {
  fixedHeader: ['repeat_on_continuation', 'first_page_only', 'review'],
  flowingRows: ['flow_across_pages', 'keep_together', 'review'],
  bottomContent: ['last_page_only', 'repeat_on_continuation', 'keep_with_parent', 'review'],
};
const blockKinds = ['unframed_text', 'region', 'table_header', 'table_record', 'table_non_record'];
const formTypes = ['structured_form', 'flow_document', 'review'];
const object = properties => ({type: 'object', required: Object.keys(properties), additionalProperties: false, properties});
const enumOf = values => ({type: 'string', enum: values});
const text = {type: 'string'};
const review = reason => ({status: 'review', reason});
const id = x => typeof x === 'string' && x.length > 0;

function requireEvidence(condition) {
  if (!condition) throw new Error('Invalid Import Evidence 0.2');
}

export async function readPreparedPagination(dir, {documentId, selectedPages} = {}) {
  const read = async file => JSON.parse(await readFile(join(dir, file), 'utf8'));
  const metadata = await read('prepared.json');
  if (metadata.evidenceV02?.version !== '0.2') throw new Error('Run prepare --evidence-v02 before pagination');
  const evidence = await read('evidence-v02.json');
  const selection = JSON.stringify(metadata.selectedPages);
  if (!Array.isArray(evidence?.pages) || JSON.stringify(evidence.pages.map(page => page?.pageNumber)) !== selection ||
      (selectedPages !== undefined && JSON.stringify(selectedPages) !== selection)) {
    throw new Error('Pagination evidence does not match the selected pages');
  }
  requireEvidence(documentId === undefined || evidence.documentId === documentId);
  return {evidence, sourcePageCount: metadata.sourcePageCount};
}

function requireAnswer(condition) {
  if (!condition) throw new Error('Invalid pagination response');
}

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function assertBox(box, width, height) {
  requireEvidence(Array.isArray(box) && box.length === 4 && box.every(Number.isFinite));
  const [left, top, right, bottom] = box;
  requireEvidence(0 <= left && left <= right && right <= width && 0 <= top && top <= bottom && bottom <= height);
}

function union(boxes) {
  const result = [...boxes[0]];
  for (const [l,t,r,b] of boxes) {
    result[0] = Math.min(result[0], l);
    result[1] = Math.min(result[1], t);
    result[2] = Math.max(result[2], r);
    result[3] = Math.max(result[3], b);
  }
  return result;
}

function readOpenTable(table, ref, words, strokes, pageSize, register) {
  const {bboxPt, bodyEnd, observedBodyBoxPt, columns, records, supportStrokeIds, reviewTextIds, reviewReasons} = table;
  requireEvidence(table.regionId === null && Array.isArray(columns) && columns.length >= 3 && Array.isArray(records));
  requireEvidence(Array.isArray(reviewReasons) && reviewReasons.every(id));
  requireEvidence(Array.isArray(supportStrokeIds) && new Set(supportStrokeIds).size >= 2 &&
    supportStrokeIds.every(key => strokes.has(key) && strokes.get(key)[1] === strokes.get(key)[3]));
  assertBox(bboxPt, ...pageSize);
  if (observedBodyBoxPt !== null) assertBox(observedBodyBoxPt, ...pageSize);
  const end = strokes.get(bodyEnd?.lineId);
  requireEvidence(bodyEnd?.status === 'observed_rule' ? end && end[0] < end[2] && end[1] === end[3] &&
    end[1] === bodyEnd.yPt && bboxPt[3] === bodyEnd.yPt :
    bodyEnd?.status === 'unresolved' && bodyEnd.lineId === null && bodyEnd.yPt === null);
  register(table, 'block', ref, 'table_header');

  const usedWords = new Set();
  function take(ids) {
    requireEvidence(Array.isArray(ids) && new Set(ids).size === ids.length &&
      ids.every(key => words.has(key) && !usedWords.has(key)));
    for (const key of ids) usedWords.add(key);
    return ids;
  }
  function takeLines(lines) {
    requireEvidence(Array.isArray(lines) && lines.every(line => Array.isArray(line) && line.length > 0));
    return take(lines.flat());
  }
  const columnRefs = new Set();
  const headingIds = [];
  const safeColumns = columns.map((column, index) => {
    requireEvidence(column && id(column.id) && !columnRefs.has(column.id) && column.leftPt < column.rightPt &&
      (index === 0 || columns[index - 1].rightPt <= column.leftPt));
    columnRefs.add(column.id);
    assertBox([column.leftPt, 0, column.rightPt, pageSize[1]], ...pageSize);
    const ids = takeLines(column.headingTextIds);
    requireEvidence(ids.length > 0);
    headingIds.push(...ids);
    return {index: index + 1, leftPt: column.leftPt, rightPt: column.rightPt, headingItems: ids.length,
      bodyItems: 0, blankCells: 0, unresolvedCells: 0};
  });
  const blocks = records.map((record, index) => {
    const recordRef = `${ref}:d${index + 1}`;
    register(record, 'block', recordRef, 'table_record');
    requireEvidence(Array.isArray(record.cells) && record.cells.length === columns.length);
    const ids = [];
    for (const [columnIndex, cell] of record.cells.entries()) {
      requireEvidence(cell && cell.columnId === columns[columnIndex].id && ['value', 'blank', 'unresolved'].includes(cell.status));
      const values = takeLines(cell.lineTextIds);
      requireEvidence((values.length > 0) === (cell.status === 'value'));
      const summary = safeColumns[columnIndex];
      summary.bodyItems += values.length;
      summary.blankCells += Number(cell.status === 'blank');
      summary.unresolvedCells += Number(cell.status === 'unresolved');
      ids.push(...values);
    }
    requireEvidence(ids.length > 0);
    return {id: recordRef, kind: 'table_record', tableId: ref, regionId: null,
      bboxPt: union(ids.map(key => words.get(key))), textItemCount: ids.length};
  });
  const nonRecordBlocks = table.nonRecordBlocks ?? [];
  requireEvidence(Array.isArray(nonRecordBlocks));
  const recordBottom = Math.max(bboxPt[1], ...blocks.map(block => block.bboxPt[3]));
  const summaries = nonRecordBlocks.map((block, index) => {
    const summaryRef = `${ref}:s${index + 1}`;
    register(block, 'block', summaryRef, 'table_non_record');
    const ids = take(block.textIds);
    requireEvidence(ids.length > 0 && bodyEnd.status === 'observed_rule' && blocks.length > 0);
    const measured = union(ids.map(key => words.get(key)));
    requireEvidence(measured[0] >= bboxPt[0] - .5 && measured[2] <= bboxPt[2] + .5 &&
      measured[1] > recordBottom && measured[3] <= bodyEnd.yPt);
    return {id: summaryRef, kind: 'table_non_record', tableId: ref, regionId: null,
      bboxPt: measured, textItemCount: ids.length};
  });
  const reviewItemCount = take(reviewTextIds).length;
  const needsReview = bodyEnd.status === 'unresolved' || reviewItemCount > 0 || reviewReasons.length > 0 ||
    safeColumns.some(column => column.unresolvedCells > 0) || blocks.length === 0;
  return {
    table: {id: ref, regionId: null, bboxPt, columns: safeColumns, observedBodyBoxPt,
      bodyEnd: {status: bodyEnd.status, yPt: bodyEnd.yPt}, reviewItemCount, needsReview},
    blocks: [{id: ref, kind: 'table_header', tableId: ref, regionId: null,
      bboxPt: union(headingIds.map(key => words.get(key))), textItemCount: headingIds.length}, ...blocks, ...summaries],
    usedWords,
  };
}

const insetSides = ['left', 'top', 'right', 'bottom'];
const textSources = ['pdf_native', 'ocr'];
const measurementBases = ['derived', 'estimated'];

function insetsOnly(insets) {
  requireEvidence(insets && insetSides.every(side => insets[side] === null ||
    Number.isFinite(insets[side]) && insets[side] >= 0));
  return Object.fromEntries(insetSides.map(side => [side, insets[side]]));
}

function measureRange(values) {
  if (!values.length) return null;
  requireEvidence(values.every(value => Number.isFinite(value) && value >= 0));
  values.sort((a,b) => a-b);
  const middle = Math.floor(values.length/2);
  const median = values.length % 2 ? values[middle] : (values[middle-1]+values[middle])/2;
  return {count:values.length,minPt:values[0],medianPt:Math.round(median*1000)/1000,maxPt:values.at(-1)};
}

function summarizeSpacing(spacing, imageOverlaps, words, size) {
  requireEvidence(Array.isArray(spacing.lineMetrics) && Array.isArray(spacing.cellInsets) && spacing.pageInsets);
  const pageInsets = Object.fromEntries(['content','rules'].map(kind => {
    const measure = spacing.pageInsets[kind];
    if (measure === null) return [kind,null];
    requireEvidence(measure && measurementBases.includes(measure.basis));
    return [kind,{basis:measure.basis,insetsPt:insetsOnly(measure.insetsPt)}];
  }));
  const lines = spacing.lineMetrics.filter(line => {
    requireEvidence(textSources.includes(line.sourceType) && Array.isArray(line.textIds) && line.textIds.length > 0 &&
      line.textIds.every(key=>words.has(key)) && (line.nextTextIds === null ||
      Array.isArray(line.nextTextIds) && line.nextTextIds.every(key=>words.has(key))));
    return !line.textIds.every(key=>imageOverlaps.has(key));
  });
  const lineMetrics = textSources.flatMap(sourceType => {
    const observed = lines.filter(line=>line.sourceType===sourceType);
    const pitches = observed.filter(line=>line.nextBaselineDistancePt!==null &&
      line.nextTextIds?.length && !line.nextTextIds.every(key=>imageOverlaps.has(key)));
    const heightBases = ['pdf_text_box','ocr_line_size','ocr_ink_box'];
    requireEvidence(observed.every(line=>heightBases.includes(line.lineHeightBasis)) &&
      pitches.every(line=>measurementBases.includes(line.nextBaselineDistanceBasis)));
    return observed.length ? [{sourceType,lineHeight:measureRange(observed.map(line=>line.lineHeightPt)),
      lineHeightBases:[...new Set(observed.map(line=>line.lineHeightBasis))],
      baselineDistance:measureRange(pitches.map(line=>line.nextBaselineDistancePt)),
      baselineDistanceBases:[...new Set(pitches.map(line=>line.nextBaselineDistanceBasis))]}] : [];
  });
  const cellInsets = spacing.cellInsets.map(cell => {
    assertBox(cell.boundsPt,...size);
    requireEvidence(measurementBases.includes(cell.basis));
    return {bboxPt:cell.boundsPt,basis:cell.basis,insetsPt:insetsOnly(cell.insetsPt)};
  });
  return {pageInsets,lineMetrics,cellInsets};
}

function readPage(source, alias, references, {legacy,includeCellInsets}) {
  const {pageNumber, pageSizePt, regions, text: words, readingOrder, tableCandidates, editableTables} = source;
  requireEvidence(Array.isArray(pageSizePt) && pageSizePt.length === 2 && pageSizePt.every(n => Number.isFinite(n) && n > 0));
  requireEvidence(Array.isArray(regions) && Array.isArray(words));
  requireEvidence(readingOrder === undefined || Array.isArray(readingOrder));
  requireEvidence(tableCandidates === undefined || Array.isArray(tableCandidates));
  requireEvidence(editableTables === undefined || Array.isArray(editableTables));
  const sourceIds = new Set();
  const wordsById = new Map();
  function register(item, type, ref, kind) {
    requireEvidence(item && id(item.id) && !sourceIds.has(item.id));
    sourceIds.add(item.id);
    if (ref) references.set(ref, {pageNumber, sourceId: item.id, type, ...(kind && {kind})});
  }
  register(source, 'page', alias);
  for (const word of words) {
    register(word, 'text');
    assertBox(word.bboxPt, ...pageSizePt);
    wordsById.set(word.id, word.bboxPt);
  }
  const graphics = legacy ? [] : (source.images ?? []).map((image,index) => {
    const ref = `${alias}:i${index+1}`;
    register(image,'image',ref);
    assertBox(image.bboxPt,...pageSizePt);
    const layer = ['background','foreground'].includes(image.layer) ? image.layer : 'unknown';
    return {id:ref,bboxPt:image.bboxPt,layer};
  });
  const [width,height] = pageSizePt;
  const area = ([l,t,r,b])=>(r-l)*(b-t);
  const foreground = graphics.filter(image=>image.layer!=='background' && area(image.bboxPt)<.75*width*height);
  const imageOverlaps = new Map();
  for (const word of words) {
    if (word.sourceType!=='ocr' || !foreground.length || area(word.bboxPt)===0) continue;
    const [l,t,r,b] = word.bboxPt;
    const matches = foreground.filter(({bboxPt:[x,y,right,bottom]})=>
      Math.max(0,Math.min(r,right)-Math.max(l,x))*Math.max(0,Math.min(b,bottom)-Math.max(t,y)) >= .75*area(word.bboxPt));
    if (matches.length) imageOverlaps.set(word.id,matches.map(image=>image.id));
  }
  const sourceByWord = new Map(words.map(word=>[word.id,word.sourceType]));
  const regionRefs = new Map();
  const safeRegions = regions.map((region, index) => {
    const ref = `${alias}:r${index + 1}`;
    register(region, 'region', ref);
    assertBox(region.bboxPt, ...pageSizePt);
    regionRefs.set(region.id, ref);
    return {id: ref, bboxPt: region.bboxPt};
  });
  const proposals = (editableTables ?? []).filter(table => {
    requireEvidence(table && ['ruled_heading', 'closed_region'].includes(table.basis));
    return table.basis === 'ruled_heading';
  });
  const strokes = new Map();
  if (proposals.length > 0) {
    requireEvidence(Array.isArray(source.lines));
    for (const line of source.lines) {
      register(line, 'line');
      assertBox(line.bboxPt, ...pageSizePt);
      strokes.set(line.id, line.bboxPt);
    }
  }
  const open = proposals.map((table, index) => readOpenTable(table, `${alias}:t${index + 1}`, wordsById, strokes, pageSizePt, register));
  const openWords = new Set();
  for (const item of open) {
    for (const key of item.usedWords) {
      requireEvidence(!openWords.has(key));
      openWords.add(key);
    }
  }
  const safeBlocks = (readingOrder ?? []).flatMap((block, index) => {
    requireEvidence(block && blockKinds.includes(block.kind));
    const ref = `${alias}:b${index + 1}`;
    requireEvidence(block.regionId === null || regionRefs.has(block.regionId));
    requireEvidence(Array.isArray(block.textIds) && block.textIds.length > 0 && block.textIds.every(key => wordsById.has(key)));
    const overlaps = block.textIds.some(key => openWords.has(key));
    register(block, 'block', overlaps ? null : ref, block.kind);
    if (overlaps) return [];
    const ocrOnly = !legacy && block.textIds.every(key=>sourceByWord.get(key)==='ocr');
    const imageOverlapIds = ocrOnly && block.textIds.every(key=>imageOverlaps.has(key))
      ? [...new Set(block.textIds.flatMap(key=>imageOverlaps.get(key)))] : [];
    return [{id: ref, kind: block.kind, regionId: regionRefs.get(block.regionId) ?? null,
      bboxPt: union(block.textIds.map(key => wordsById.get(key))), textItemCount: block.textIds.length,
      ...(ocrOnly ? {textSource:'ocr'} : {}), ...(imageOverlapIds.length ? {imageOverlapIds} : {})}];
  });
  const seenTables = new Set();
  const safeTables = (tableCandidates ?? []).map(table => {
    requireEvidence(table && regionRefs.has(table.regionId) && !seenTables.has(table.regionId));
    seenTables.add(table.regionId);
    requireEvidence(Array.isArray(table.columns) && table.columns.length >= 3);
    return {regionId: regionRefs.get(table.regionId), columns: table.columns.map((column, index) => {
      requireEvidence(column && column.index === index + 1 && typeof column.leftPt === 'number' && typeof column.rightPt === 'number');
      assertBox([column.leftPt, 0, column.rightPt, pageSizePt[1]], ...pageSizePt);
      requireEvidence(Array.isArray(column.headingTextIds) && Array.isArray(column.bodyTextIds) &&
        [...column.headingTextIds, ...column.bodyTextIds].every(key => wordsById.has(key)));
      return {index: index + 1, leftPt: column.leftPt, rightPt: column.rightPt,
        headingItems: column.headingTextIds.length, bodyItems: column.bodyTextIds.length};
    })};
  });
  const spacing = !legacy && source.spacing ? summarizeSpacing(source.spacing,imageOverlaps,wordsById,pageSizePt) : null;
  if (spacing && !includeCellInsets) delete spacing.cellInsets;
  return {id: alias, pageNumber, sizePt: pageSizePt, regions: safeRegions, blocks: [...safeBlocks, ...open.flatMap(item => item.blocks)],
    tables: [...safeTables, ...open.map(item => item.table)],
    ...(!legacy && ['pdf_native','image_pdf','mixed'].includes(source.sourceType) ? {sourceType:source.sourceType} : {}),
    ...(graphics.length ? {graphics} : {}), ...(spacing ? {spacing} : {})};
}

const instructions = `Recommend how FlowDoc should paginate records from the supplied layout. For each decision cite target and supporting IDs from the summary. Use geometry and reading blocks. Return review with insufficient evidence when an action cannot be supported. A single selected page cannot demonstrate observed pagination even when the source is longer. A recommendation for an unseen continuation is inferred. State concrete uncertainties, using supporting IDs. The summary contains layout evidence only. Never invent IDs or document content.`;
const openInstructions = ` A table with a null regionId has a measured heading and separate record candidates. An unresolved bodyEnd does not establish where the table ends. If a table needs review, keep flowingRows and bottomContent in review. Separate source pages containing records do not establish observed continuation.`;
const spacingInstructions = ` The page geometry and spacing come from Import Evidence 0.2 in PDF points. Consider page insets, line heights and baseline distances separately. Estimated OCR measurements can support, but cannot establish, missing boundaries. Blocks with imageOverlapIds are OCR inside graphics; do not use them as structural evidence for header, record, or bottom policies. For review use targetIds:[] and put supporting IDs in evidenceIds.`;
const bandsInstructions = ` Use sourcePageBands to distinguish actual continuations from separate forms. The observed groups use printed page counters and exclude conflicting document keys. Interpret page header, table heading and page footer independently. Each observed policy describes where that band appears in its own group. A single-page or unconfirmed pattern is not proof of repetition. Cite at least two pages of the same observed group for observed pagination.`;

export function stagePaginationRequest(evidence, {model, sourcePageCount, maxInputBytes = 48 * 1024,
  legacy = false, includeCellInsets = true, bandEvidence = true} = {}) {
  requireEvidence(evidence?.version === '0.2' && Array.isArray(evidence.pages) && evidence.pages.length > 0);
  requireEvidence(Number.isInteger(sourcePageCount) && sourcePageCount > 0 && id(model) && Number.isInteger(maxInputBytes) && maxInputBytes > 0);
  const seenPages = new Set();
  const references = new Map();
  const pages = evidence.pages.map((page, index) => {
    requireEvidence(page && Number.isInteger(page.pageNumber) && page.pageNumber > 0 && page.pageNumber <= sourcePageCount && !seenPages.has(page.pageNumber));
    seenPages.add(page.pageNumber);
    return readPage(page, `p${index + 1}`, references,{legacy,includeCellInsets});
  });
  const sourcePagesWithRecords = pages.filter(page => page.tables.some(table => page.blocks.some(block => block.kind === 'table_record' &&
    (table.id ? block.tableId === table.id : block.regionId === table.regionId)))).map(page => page.pageNumber);
  if (!sourcePagesWithRecords.length) {
    return review('no-reviewed-table-candidate');
  }
  const openTables = pages.flatMap(page => page.tables.filter(table => table.id));
  const reviewTables = openTables.filter(table => table.needsReview).map(table => references.get(table.id));
  const bandObservation = !legacy&&bandEvidence ? observeSourcePageBands(evidence.pages) : null;
  const hasBandComparison = bandObservation && pages.length>1;
  const mayObservePagination = bandObservation ? bandObservation.groups.length>0 : openTables.length===0&&pages.length>1;
  const ids = {type: 'array', items: text};
  const decision = values => object({policy: enumOf(values), targetIds: ids, evidenceIds: ids,
    basis: enumOf(['inferred', 'insufficient']), reason: text});
  const schema = object({formType: enumOf(formTypes),
    fixedHeader: decision(policies.fixedHeader), flowingRows: decision(policies.flowingRows),
    bottomContent: decision(policies.bottomContent),
    paginationEvidence: enumOf(mayObservePagination ? ['not_observed', 'observed'] : ['not_observed']),
    unknowns: {type: 'array', items: object({reason: text, evidenceIds: ids})}});
  const hasOpenSummaries = pages.some(page => page.blocks.some(block => block.kind === 'table_non_record' && block.tableId));
  const detached = ' A table_non_record block below the final measured record is separate from the flowing records. Consider it for bottomContent. For multiple independent complete forms, apply supported policies to each source page and cite its own table header, records, and detached blocks as targets.';
  const request = {model, store: false, instructions: instructions +
     (openTables.length ? openInstructions : '') + (hasOpenSummaries ? detached : '') + (legacy ? '' : spacingInstructions) +
     (hasBandComparison ? bandsInstructions : ''),
     input: JSON.stringify({...(legacy ? {} : {evidenceVersion:evidence.version}), sourcePageCount, pages,
       ...(hasBandComparison?{sourcePageBands:{observed:bandObservation.groups,
         single:pages.filter(page=>bandObservation.byPage.get(page.pageNumber).basis==='provisional').map(page=>page.pageNumber),
         review:pages.filter(page=>bandObservation.byPage.get(page.pageNumber).basis==='review').map(page=>page.pageNumber)}}:{})}),
    max_output_tokens: 1400, text: {format: {type: 'json_schema', name: 'flowdoc_pagination_evidence', strict: true, schema}}};
  const requestBytes = Buffer.byteLength(JSON.stringify(request));
  if (requestBytes > maxInputBytes && !legacy && includeCellInsets && pages.some(page=>page.spacing?.cellInsets.length)) {
    return stagePaginationRequest(evidence,{model,sourcePageCount,maxInputBytes,includeCellInsets:false,bandEvidence});
  }
  if (requestBytes > maxInputBytes) return review('layout-evidence-exceeds-request-budget');
  return {status: 'staged', request, requestBytes, references, selectedPageCount: pages.length, sourcePagesWithRecords,
    mayObservePagination, reviewTables,bandObservation};
}

function checkReferences(ids, context) {
  requireAnswer(Array.isArray(ids) && new Set(ids).size === ids.length && ids.every(key => context.references.has(key)));
  return ids.map(key => context.references.get(key));
}

const allowedTargets = {
  fixedHeader: new Set(['region', 'table_header']),
  flowingRows: new Set(['table_record']),
  bottomContent: new Set(['region', 'table_non_record']),
};

export function interpretPaginationResponse(context, answer) {
  requireAnswer(context?.status === 'staged');
  const sections = Object.keys(policies);
  requireAnswer(exactKeys(answer, ['formType', ...sections, 'paginationEvidence', 'unknowns']));
  requireAnswer(formTypes.includes(answer.formType));
  requireAnswer(answer.paginationEvidence === 'not_observed' || (context.mayObservePagination && answer.paginationEvidence === 'observed'));
  requireAnswer(Array.isArray(answer.unknowns));
  const nonempty = value => typeof value === 'string' && value.trim().length > 0;
  const citedPages = new Set();
  const decisions = Object.fromEntries(sections.map(section => {
    const value = answer[section];
    requireAnswer(exactKeys(value, ['policy', 'targetIds', 'evidenceIds', 'basis', 'reason']));
    requireAnswer(policies[section].includes(value.policy) && nonempty(value.reason));
    const isReview = value.policy === 'review';
    requireAnswer(value.basis === (isReview ? 'insufficient' : 'inferred'));
    const targets = checkReferences(value.targetIds, context);
    const support = checkReferences(value.evidenceIds, context);
    requireAnswer(isReview || targets.length > 0 && support.length > 0 &&
      targets.every(target => allowedTargets[section].has(target.kind ?? target.type)));
    const evidence = isReview ? [...new Set([...support,...targets])] : support;
    for (const item of evidence) citedPages.add(item.pageNumber);
    return [section,{policy: value.policy, basis: value.basis, reason: value.reason, targets:isReview?[]:targets, evidence}];
  }));
  if (answer.formType === 'review') requireAnswer(sections.every(section => decisions[section].policy === 'review'));
  if (answer.paginationEvidence === 'observed') requireAnswer(context.bandObservation
    ? context.bandObservation.groups.some(group=>group.pages.filter(page=>citedPages.has(page)).length>=2)
    : citedPages.size>=2);
  const unknowns = answer.unknowns.map(item => {
    requireAnswer(exactKeys(item, ['reason', 'evidenceIds']) && nonempty(item.reason));
    return {reason: item.reason, evidence: checkReferences(item.evidenceIds, context)};
  });
  if (context.selectedPageCount === 1 || sections.some(section => decisions[section].policy === 'review')) requireAnswer(unknowns.length > 0);
  if (context.reviewTables.length) {
    const reason = 'The source table has unresolved record or lower-bound evidence.';
    unknowns.push({reason, evidence: context.reviewTables});
    for (const section of ['flowingRows', 'bottomContent']) {
      const prior = decisions[section];
      decisions[section] = prior.policy==='review'
        ? {...prior,evidence:[...new Set([...prior.evidence,...context.reviewTables])]}
        : {policy: 'review', basis: 'insufficient', reason, targets: [], evidence: context.reviewTables};
    }
  }
  return {status: sections.some(section => decisions[section].policy === 'review') ? 'review' : 'inferred',
    formType: answer.formType, paginationEvidence: answer.paginationEvidence, decisions, unknowns};
}

export async function requestPaginationDecision(context,{key,signal}){
  const body=JSON.stringify(context.request);
  const timeout=AbortSignal.timeout(90000);
  const response=await fetch('https://api.openai.com/v1/responses',{
    method:'POST',redirect:'error',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body,signal:signal?AbortSignal.any([signal,timeout]):timeout,
  });
  if(!response.ok)throw Error('Pagination API failed with HTTP '+response.status);
  const answer=await response.json();
  const parts=answer.output?.flatMap(item=>item.content??[])??[];
  if(answer.status!=='completed'||parts.some(item=>item.type==='refusal'))throw Error('Pagination API did not complete');
  const parsed=JSON.parse(parts.filter(item=>item.type==='output_text').map(item=>item.text).join('\n'));
  const decision=interpretPaginationResponse(context,parsed);
  return {...decision,model:context.request.model,requestSha256:createHash('sha256').update(body).digest('hex'),
    requestBytes:context.requestBytes,usage:answer.usage,requestId:response.headers.get('x-request-id')};
}
