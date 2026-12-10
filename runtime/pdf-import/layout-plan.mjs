import {evaluateFormBands} from './layout-form.mjs';

/** Build a local composition plan from measured evidence and resolved policy IDs. */
class PlanReview extends Error {}
const requirePlan = (condition, reason) => { if (!condition) throw new PlanReview(reason); };
const validId = value => typeof value === 'string' && value.length > 0;
const half = (a,b) => (a+b)/2;
const diameter = values => Math.max(...values) - Math.min(...values);
const average = values => values.reduce((total,value) => total+value,0)/values.length;
const centerY = ({bboxPt:[,y0,,y1]}) => half(y0,y1);
const height = ({bboxPt:[,y0,,y1]}) => y1-y0;

function boxOf(items) {
  return items.reduce(([l,t,r,b],{bboxPt:[x0,y0,x1,y1]}) =>
    [Math.min(l,x0),Math.min(t,y0),Math.max(r,x1),Math.max(b,y1)], [Infinity,Infinity,-Infinity,-Infinity]);
}

function validBox(box, size) {
  return Array.isArray(box) && box.length === 4 && box.every(Number.isFinite)
    && 0 <= box[0] && box[0] <= box[2] && box[2] <= size[0]
    && 0 <= box[1] && box[1] <= box[3] && box[3] <= size[1];
}

function indexById(items, label) {
  requirePlan(Array.isArray(items), 'missing-'+label);
  const index = new Map();
  for (const item of items) {
    requirePlan(item && validId(item.id) && !index.has(item.id), 'ambiguous-'+label+'-id');
    index.set(item.id,item);
  }
  return index;
}

function sameIds(a,b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length
    && a.length === new Set(a).size && b.length === new Set(b).size
    && a.every(id => b.includes(id));
}

function line(words) {
  const bboxPt = boxOf(words);
  return {textIds:words.map(word => word.id),text:words.map(word => word.text).join(' '),bboxPt,
    runs:words.flatMap((word,index) => word.runs.map((run,runIndex) => ({
      text:(index && !runIndex ? ' ' : '')+run.text,styleId:run.styleId,
      sourceTextId:word.id,bboxPt:word.bboxPt,
    }))),
    baselinePt:null,geometryBasis:'word-box-union'};
}

function visualLines(words) {
  const stacks = [];
  for (const word of [...words].sort((a,b) => centerY(a)-centerY(b) || a.bboxPt[0]-b.bboxPt[0])) {
    const last = stacks.at(-1);
    if (!last || centerY(word)-centerY(last[0]) > Math.max(.8, .32*Math.min(height(word),height(last[0])))) {
      stacks.push([word]);
    } else {
      last.push(word);
    }
  }
  return stacks.flatMap(stack => {
    const chunks = [];
    const gap = Math.max(3,average(stack.map(height))*1.2);
    for (const word of stack.sort((a,b) => a.bboxPt[0]-b.bboxPt[0])) {
      if (!chunks.length || word.bboxPt[0]-chunks.at(-1).at(-1).bboxPt[2] > gap) chunks.push([]);
      chunks.at(-1).push(word);
    }
    return chunks.map(line);
  });
}

function alignment(lines) {
  if (lines.length < 2) return {mode:'line_positions',anchorPt:null};
  const widths = lines.map(({bboxPt:[left,,right]}) => right-left);
  const tolerance = Math.max(.65, Math.min(3,average(lines.map(height))*.27));
  if (diameter(widths) < tolerance*1.5) return {mode:'line_positions',anchorPt:null};
  const hypotheses = [
    ['left',lines.map(({bboxPt:[left]}) => left)],
    ['center',lines.map(({bboxPt:[left,,right]}) => half(left,right))],
    ['right',lines.map(({bboxPt:[,,right]}) => right)],
  ].map(([mode,points]) => ({mode,anchorPt:average(points),spreadPt:diameter(points)}));
  hypotheses.sort((a,b) => a.spreadPt-b.spreadPt);
  return hypotheses[0].spreadPt <= tolerance && hypotheses[1].spreadPt-hypotheses[0].spreadPt > tolerance*.35
    ? hypotheses[0] : {mode:'line_positions',anchorPt:null};
}

function targetIds(decision, key, policy, pageNumber) {
  const selected = decision?.decisions?.[key];
  requirePlan(selected?.policy === policy && selected.basis === 'inferred'
    && Array.isArray(selected.targets) && selected.targets.length > 0, 'unresolved-'+key);
  requirePlan(selected.targets.every(target => validId(target?.sourceId) && target.pageNumber === pageNumber)
    && new Set(selected.targets.map(target => target.sourceId)).size === selected.targets.length, 'invalid-'+key+'-targets');
  return selected.targets.map(target => target.sourceId);
}

function graphicsPlan(page, assets, size, tableBox, closingStart) {
  const [,tableTop,,tableBottom] = tableBox;
  function zones(box) {
    const [,top,,bottom] = box;
    return ['upper','table','closing'].filter(zone => {
      if (zone === 'upper') return top <= tableTop+.35;
      if (zone === 'table') return top <= tableBottom+.35 && bottom >= tableTop-.35;
      return bottom >= closingStart-.35;
    });
  }
  const strokes = [...indexById(page.lines,'stroke').values()].map(stroke => {
    requirePlan(validBox(stroke.bboxPt,size),'invalid-stroke-geometry');
    return {...stroke,zones:zones(stroke.bboxPt)};
  });
  const images = [...indexById(page.images,'image').values()].map(image => {
    requirePlan(validBox(image.bboxPt,size) && assets.has(image.assetId),'invalid-image-source');
    return {...image,zones:zones(image.bboxPt)};
  });
  return {strokes,images,assets:[...assets.values()]};
}

function compilePlan(evidence, decision) {
  requirePlan(evidence?.version === '0.2' && Array.isArray(evidence.pages) && evidence.pages.length === 1,'single-evidence-page-required');
  const [page] = evidence.pages;
  requirePlan(page?.sourceType === 'pdf_native' && Number.isInteger(page.pageNumber) && page.pageNumber > 0
    && Array.isArray(page.pageSizePt) && page.pageSizePt.length === 2 && page.pageSizePt.every(n => Number.isFinite(n) && n > 0),
    'native-page-required');
  requirePlan(decision && ['inferred','review'].includes(decision.status) && decision.paginationEvidence === 'not_observed'
    && (!decision.selectedPages || sameIds(decision.selectedPages,[page.pageNumber])), 'unverified-decision-page');
  const {pageNumber,pageSizePt:size} = page;
  const styles = indexById(evidence.styles,'style');
  const assets = indexById(evidence.assets,'asset');
  const words = indexById(page.text,'text');
  const regions = indexById(page.regions,'region');
  const readings = indexById(page.readingOrder,'reading-block');
  requirePlan(Array.isArray(page.editableTables) && page.editableTables.length === 1,'one-editable-table-required');
  const [table] = page.editableTables;
  requirePlan(table?.basis === 'closed_region' && validBox(table.bboxPt,size)
    && regions.get(table.regionId)?.sourceType === 'pdf_native'
    && validBox(regions.get(table.regionId)?.bboxPt,size)
    && table.bboxPt.every((position,i) => Math.abs(position-regions.get(table.regionId).bboxPt[i]) <= .05)
    && table.bodyEnd?.status === 'bounded_by_region' && Math.abs(table.bodyEnd.yPt-table.bboxPt[3]) <= .05,
    'unconfirmed-table-footprint');
  requirePlan(Array.isArray(table.reviewReasons) && Array.isArray(table.reviewTextIds)
    && !table.reviewReasons.length && !table.reviewTextIds.length, 'unresolved-source-table');

  const used = new Set();
  function take(ids) {
    requirePlan(Array.isArray(ids) && ids.length,'missing-text-membership');
    return ids.map(id => {
      const word = words.get(id);
      requirePlan(word?.sourceType === 'pdf_native' && validBox(word.bboxPt,size)
        && typeof word.text === 'string' && word.text.isWellFormed()
        && Array.isArray(word.runs) && word.runs.length && word.runs.every(run => typeof run.text === 'string' && styles.has(run.styleId)),
        'invalid-native-text');
      requirePlan(!used.has(id),'duplicate-text-membership');
      used.add(id);
      return word;
    });
  }
  const headerIds = targetIds(decision,'fixedHeader','repeat_on_continuation',pageNumber);
  const recordIds = targetIds(decision,'flowingRows','flow_across_pages',pageNumber);
  const closingIds = targetIds(decision,'bottomContent','last_page_only',pageNumber);
  const [header] = headerIds.map(id => readings.get(id));
  requirePlan(headerIds.length === 1 && header?.kind === 'table_header' && header.regionId === table.regionId,
    'header-outside-selected-table');
  const knownColumns = indexById(table.columns,'column');
  const knownRecords = indexById(table.records,'record');
  requirePlan(knownColumns.size > 0 && sameIds(recordIds,[...knownRecords.keys()]),'record-membership-disagrees');
  const [tableLeft,tableTop,tableRight,tableBottom] = table.bboxPt;
  function tableLine(ids) {
    const value = line(take(ids));
    const [left,top,right,bottom] = value.bboxPt;
    requirePlan(left >= tableLeft-.5 && top >= tableTop-.5 && right <= tableRight+.5 && bottom <= tableBottom+.5,
      'table-text-outside-observed-footprint');
    return value;
  }
  let previous = tableLeft;
  const columns = [...knownColumns.values()].map(column => {
    requirePlan(Number.isFinite(column.rightPt) && Number.isFinite(column.leftPt) && column.rightPt > column.leftPt
      && Math.abs(column.leftPt-previous) <= .05 && column.rightPt <= tableRight+.05
      && Array.isArray(column.headingTextIds) && column.headingTextIds.length, 'invalid-column-geometry');
    previous = column.rightPt;
    const lines = column.headingTextIds.map(tableLine);
    return {sourceColumnId:column.id,leftPt:column.leftPt,rightPt:column.rightPt,heading:{lines}};
  });
  requirePlan(Math.abs(previous-tableRight) <= .05 && sameIds(header.textIds,columns.flatMap(column => column.heading.lines.flatMap(row => row.textIds))),
    'header-membership-disagrees');
  const records = [...knownRecords.values()].map(record => {
    const block = readings.get(record.id);
    requirePlan(block?.kind === 'table_record' && block.regionId === table.regionId
      && Array.isArray(record.cells) && record.cells.length === columns.length,'record-outside-selected-table');
    const cells = record.cells.map((cell,i) => {
      const column = columns[i];
      requirePlan(cell?.columnId === column.sourceColumnId && ['blank','value','unresolved'].includes(cell.status)
        && Array.isArray(cell.lineTextIds) && (cell.lineTextIds.length > 0) === (cell.status === 'value'), 'invalid-record-cell');
      const lines = cell.lineTextIds.map(tableLine);
      return {sourceColumnId:cell.columnId,status:cell.status,lines,alignment:alignment(lines)};
    });
    const lines = cells.flatMap(cell => cell.lines);
    requirePlan(lines.length > 0 && sameIds(block.textIds,lines.flatMap(row => row.textIds)), 'record-membership-disagrees');
    return {sourceId:record.id,bboxPt:boxOf(lines),cells};
  });

  const closingRegionIds = new Set();
  const summaryTargets = new Set();
  for (const id of closingIds) {
    const region = regions.get(id), block = readings.get(id);
    if (region) {
      requirePlan(validBox(region.bboxPt,size) && region.bboxPt[1] >= tableBottom-.35,'closing-region-overlaps-table');
      closingRegionIds.add(id);
    } else if (block?.kind === 'table_non_record' && block.regionId === table.regionId) {
      summaryTargets.add(id);
    } else {
      throw new PlanReview('unknown-closing-target');
    }
  }
  for (const region of regions.values()) requirePlan(validBox(region.bboxPt,size),'invalid-region-geometry');
  const graphics=graphicsPlan(page,assets,size,table.bboxPt,tableBottom);
  const form=evaluateFormBands({formType:decision.formType,regions:regions.values(),strokes:graphics.strokes,tableBoxPt:table.bboxPt});
  // A separately targeted trailing block must retain its last-page treatment.
  if ([...closingRegionIds].some(id=>!form.footerRegionIds.includes(id))) form.footerRegionIds=[];
  for (const id of form.footerRegionIds) closingRegionIds.add(id);
  const upper = {bboxPt:null,blocks:[],regions:[],policy:form.kind==='fixed_form'?'repeat_on_continuation':'review'};
  const closing = {bboxPt:null,blocks:[],regions:[],policy:form.footerRegionIds.length?'repeat_on_continuation':'last_page_only'};
  for (const region of regions.values()) {
    if (region.id === table.regionId) continue;
    if (closingRegionIds.has(region.id)) closing.regions.push(region);
    else if (region.bboxPt[3] <= tableTop+.35) upper.regions.push(region);
  }
  const summary = [];
  const unknownReadingBlockIds = [];
  for (const block of readings.values()) {
    if (headerIds.includes(block.id) || recordIds.includes(block.id)) continue;
    requirePlan(Array.isArray(block.textIds) && block.textIds.length && block.textIds.every(id => validBox(words.get(id)?.bboxPt,size)),
      'missing-text-membership');
    const bboxPt = boxOf(block.textIds.map(id => words.get(id)));
    const metadata = {sourceId:block.id,regionId:block.regionId,bboxPt};
    if (block.kind === 'table_non_record' && block.regionId === table.regionId) {
      summary.push({...metadata,policy:summaryTargets.has(block.id) ? 'last_page_only' : 'review',lines:visualLines(take(block.textIds))});
    } else if (closingRegionIds.has(block.regionId)) {
      closing.blocks.push({...metadata,lines:visualLines(take(block.textIds))});
    } else if (bboxPt[3] <= tableTop+.35) {
      upper.blocks.push({...metadata,lines:visualLines(take(block.textIds))});
    } else {
      unknownReadingBlockIds.push(block.id);
    }
  }
  const upperParts = [...upper.regions,...upper.blocks], closingParts = [...closing.regions,...closing.blocks];
  if (upperParts.length) upper.bboxPt = boxOf(upperParts);
  if (closingParts.length) closing.bboxPt = boxOf(closingParts);
  const unresolved = records.flatMap(record => record.cells.filter(cell => cell.status === 'unresolved')
    .map(cell => ({recordId:record.sourceId,columnId:cell.sourceColumnId})));
  return {status:'planned',page:{pageNumber,sizePt:size},
    table:{sourceRegionId:table.regionId,bboxPt:table.bboxPt,bodyEndPt:table.bodyEnd.yPt,columns,
      sourceHeadingId:header.id,records,summary,columnGuides:table.columnGuides},
    upper,closing,form,graphics,
    styles:[...styles.values()],relationships:page.relationships??[],
    review:{unknowns:decision.unknowns??[],unknownReadingBlockIds,unresolved,
      unassignedTextIds:[...words.keys()].filter(id => !used.has(id)),
      notes:[...(form.kind==='fixed_form'?[]:['Upper-form repetition remains unresolved.']),
        'Text lines use PDF word boxes. Baselines and source whitespace between words are unavailable.',
        'Alignment is inferred only from consistent anchors in multiple distinct-width lines.',
        ...(summary.some(block => block.policy === 'review') ? ['The source summary is present without a supporting last-page target.'] : [])]}};
}

export function planFromEvidence(evidence, decision) {
  try {
    return compilePlan(evidence,decision);
  } catch (error) {
    if (!(error instanceof PlanReview)) throw error;
    return {status:'review',reasons:[error.message]};
  }
}
