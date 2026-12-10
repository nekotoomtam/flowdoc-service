import { Buffer } from 'node:buffer';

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

function readPage(source, alias, references) {
  const {pageNumber, pageSizePt, regions, text: words, readingOrder, tableCandidates} = source;
  requireEvidence(Array.isArray(pageSizePt) && pageSizePt.length === 2 && pageSizePt.every(n => Number.isFinite(n) && n > 0));
  requireEvidence(Array.isArray(regions) && Array.isArray(words));
  requireEvidence(readingOrder === undefined || Array.isArray(readingOrder));
  requireEvidence(tableCandidates === undefined || Array.isArray(tableCandidates));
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
  const regionRefs = new Map();
  const safeRegions = regions.map((region, index) => {
    const ref = `${alias}:r${index + 1}`;
    register(region, 'region', ref);
    assertBox(region.bboxPt, ...pageSizePt);
    regionRefs.set(region.id, ref);
    return {id: ref, bboxPt: region.bboxPt};
  });
  const safeBlocks = (readingOrder ?? []).map((block, index) => {
    requireEvidence(block && blockKinds.includes(block.kind));
    const ref = `${alias}:b${index + 1}`;
    register(block, 'block', ref, block.kind);
    requireEvidence(block.regionId === null || regionRefs.has(block.regionId));
    requireEvidence(Array.isArray(block.textIds) && block.textIds.length > 0 && block.textIds.every(key => wordsById.has(key)));
    return {id: ref, kind: block.kind, regionId: regionRefs.get(block.regionId) ?? null,
      bboxPt: union(block.textIds.map(key => wordsById.get(key))), textItemCount: block.textIds.length};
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
  return {id: alias, pageNumber, sizePt: pageSizePt, regions: safeRegions, blocks: safeBlocks, tables: safeTables};
}

const instructions = `Recommend how FlowDoc should paginate records from the supplied layout. For each decision cite target and supporting IDs from the summary. Use geometry and reading blocks. Return review with insufficient evidence when an action cannot be supported. A single selected page cannot demonstrate observed pagination even when the source is longer. A recommendation for an unseen continuation is inferred. State concrete uncertainties, using supporting IDs. The summary contains layout evidence only. Never invent IDs or document content.`;

export function stagePaginationRequest(evidence, {model, sourcePageCount, maxInputBytes = 48 * 1024} = {}) {
  requireEvidence(evidence?.version === '0.2' && Array.isArray(evidence.pages) && evidence.pages.length > 0);
  requireEvidence(Number.isInteger(sourcePageCount) && sourcePageCount > 0 && id(model) && Number.isInteger(maxInputBytes) && maxInputBytes > 0);
  const seenPages = new Set();
  const references = new Map();
  const pages = evidence.pages.map((page, index) => {
    requireEvidence(page && Number.isInteger(page.pageNumber) && page.pageNumber > 0 && page.pageNumber <= sourcePageCount && !seenPages.has(page.pageNumber));
    seenPages.add(page.pageNumber);
    return readPage(page, `p${index + 1}`, references);
  });
  if (!pages.some(page => page.tables.length && page.blocks.some(block => block.kind === 'table_record'))) {
    return review('no-reviewed-table-candidate');
  }
  const ids = {type: 'array', items: text};
  const decision = values => object({policy: enumOf(values), targetIds: ids, evidenceIds: ids,
    basis: enumOf(['inferred', 'insufficient']), reason: text});
  const schema = object({formType: enumOf(formTypes),
    fixedHeader: decision(policies.fixedHeader), flowingRows: decision(policies.flowingRows),
    bottomContent: decision(policies.bottomContent),
    paginationEvidence: enumOf(pages.length > 1 ? ['not_observed', 'observed'] : ['not_observed']),
    unknowns: {type: 'array', items: object({reason: text, evidenceIds: ids})}});
  const request = {model, store: false, instructions, input: JSON.stringify({sourcePageCount, pages}),
    max_output_tokens: 1400, text: {format: {type: 'json_schema', name: 'flowdoc_pagination_evidence', strict: true, schema}}};
  const requestBytes = Buffer.byteLength(JSON.stringify(request));
  if (requestBytes > maxInputBytes) return review('layout-evidence-exceeds-request-budget');
  return {status: 'staged', request, requestBytes, references, selectedPageCount: pages.length};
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
  requireAnswer(answer.paginationEvidence === 'not_observed' || (context.selectedPageCount > 1 && answer.paginationEvidence === 'observed'));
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
    const evidence = checkReferences(value.evidenceIds, context);
    requireAnswer(isReview ? targets.length === 0 : targets.length > 0 && evidence.length > 0 &&
      targets.every(target => allowedTargets[section].has(target.kind ?? target.type)));
    for (const item of evidence) citedPages.add(item.pageNumber);
    return [section,{policy: value.policy, basis: value.basis, reason: value.reason, targets, evidence}];
  }));
  if (answer.formType === 'review') requireAnswer(sections.every(section => decisions[section].policy === 'review'));
  if (answer.paginationEvidence === 'observed') requireAnswer(citedPages.size >= 2);
  const unknowns = answer.unknowns.map(item => {
    requireAnswer(exactKeys(item, ['reason', 'evidenceIds']) && nonempty(item.reason));
    return {reason: item.reason, evidence: checkReferences(item.evidenceIds, context)};
  });
  if (context.selectedPageCount === 1 || sections.some(section => decisions[section].policy === 'review')) requireAnswer(unknowns.length > 0);
  return {status: sections.some(section => decisions[section].policy === 'review') ? 'review' : 'inferred',
    formType: answer.formType, paginationEvidence: answer.paginationEvidence, decisions, unknowns};
}
