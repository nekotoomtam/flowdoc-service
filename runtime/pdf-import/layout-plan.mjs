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

function validateTableFootprint(table,regions,page,size) {
  requirePlan(validBox(table?.bboxPt,size),'unconfirmed-table-footprint');
  const [left,top,right,bottom] = table.bboxPt;
  if(table.basis === 'ruled_heading') {
    const strokes=indexById(page.lines,'stroke');
    const spansTable=(id,y)=>{
      const stroke=strokes.get(id);
      if(stroke?.sourceType!=='pdf_native'||stroke.style?.basis!=='exact')return false;
      const [l,t,r,b]=stroke.bboxPt;
      return Math.abs(t-y)<=.35&&Math.abs(b-y)<=.35&&l<=left+.35&&r>=right-.35;
    };
    requirePlan(table.regionId===null&&table.bodyEnd?.status==='observed_rule'&&
      bottom===table.bodyEnd.yPt&&spansTable(table.bodyEnd.lineId,bottom)&&
      Array.isArray(table.supportStrokeIds)&&table.supportStrokeIds.some(id=>spansTable(id,top)),
    'unconfirmed-table-footprint');
    return;
  }
  const region=regions.get(table.regionId);
  requirePlan(table.basis==='closed_region'&&region?.sourceType==='pdf_native'&&validBox(region.bboxPt,size)&&
    table.bboxPt.every((position,i)=>Math.abs(position-region.bboxPt[i])<=.05)&&
    table.bodyEnd?.status==='bounded_by_region'&&Math.abs(table.bodyEnd.yPt-bottom)<=.05,
  'unconfirmed-table-footprint');
}

function openReadings(readingOrder,table) {
  const header={id:table.id,kind:'table_header',regionId:null,
    textIds:table.columns.flatMap(column=>column.headingTextIds.flat())};
  const rows=table.records.map(record=>({id:record.id,kind:'table_record',regionId:null,
    textIds:record.cells.flatMap(cell=>cell.lineTextIds.flat())}));
  const summaries=(table.nonRecordBlocks??[]).map(block=>({...block,kind:'table_non_record',regionId:null}));
  const tableBlocks=[header,...rows,...summaries];
  const claimed=new Set(tableBlocks.flatMap(block=>block.textIds));
  const remaining=readingOrder.flatMap(block=>{
    const textIds=block.textIds.filter(id=>!claimed.has(id));
    return textIds.length?[{...block,textIds}]:[];
  });
  return [...tableBlocks,...remaining];
}

function compilePlan(evidence, decision) {
  requirePlan(evidence?.version === '0.2' && Array.isArray(evidence.pages) && evidence.pages.length === 1,'single-evidence-page-required');
  const [page] = evidence.pages;
  requirePlan(page?.sourceType === 'pdf_native' && Number.isInteger(page.pageNumber) && page.pageNumber > 0
    && Array.isArray(page.pageSizePt) && page.pageSizePt.length === 2 && page.pageSizePt.every(n => Number.isFinite(n) && n > 0),
    'native-page-required');
  const measured=decision?.sourceBands?.basis==='observed'?decision.sourceBands:null;
  requirePlan(decision && ['inferred','review'].includes(decision.status) &&
    (decision.paginationEvidence === 'not_observed' || measured && decision.paginationEvidence==='observed')
    && (!decision.selectedPages || sameIds(decision.selectedPages,[page.pageNumber])), 'unverified-decision-page');
  const {pageNumber,pageSizePt:size} = page;
  const styles = indexById(evidence.styles,'style');
  const assets = indexById(evidence.assets,'asset');
  const words = indexById(page.text,'text');
  const regions = indexById(page.regions,'region');
  const sourceReadings=indexById(page.readingOrder,'reading-block');
  requirePlan(Array.isArray(page.editableTables) && page.editableTables.length === 1,'one-editable-table-required');
  const [table] = page.editableTables;
  validateTableFootprint(table,regions,page,size);
  requirePlan(Array.isArray(table.reviewReasons) && Array.isArray(table.reviewTextIds)
    && !table.reviewReasons.length && !table.reviewTextIds.length, 'unresolved-source-table');
  const ruled=table.basis==='ruled_heading';
  const knownColumns = indexById(table.columns,'column');
  const knownRecords = indexById(table.records,'record');
  if(ruled){
    requirePlan(table.nonRecordBlocks===undefined||Array.isArray(table.nonRecordBlocks),'invalid-table-summary');
    const groups=[...table.columns.map(c=>c.headingTextIds),...table.records.flatMap(r=>r.cells.map(c=>c.lineTextIds))];
    requirePlan(groups.every(lines=>Array.isArray(lines)&&lines.every(ids=>Array.isArray(ids)&&ids.length)),
      'invalid-table-membership');
    for(const item of table.nonRecordBlocks??[])requirePlan(Array.isArray(item?.textIds)&&item.textIds.length,'invalid-table-summary');
    for(const block of sourceReadings.values())requirePlan(Array.isArray(block.textIds),'missing-text-membership');
  }
  const readings=ruled?indexById(openReadings(page.readingOrder,table),'reading-block'):sourceReadings;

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
  // A single native record already has an unbreakable row in the authored graph.
  const keepsSingleRecord=ruled&&knownRecords.size===1&&decision.decisions?.flowingRows?.policy==='keep_together';
  const recordIds = targetIds(decision,'flowingRows',keepsSingleRecord?'keep_together':'flow_across_pages',pageNumber);
  const closingIds = measured ? [] : targetIds(decision,'bottomContent','last_page_only',pageNumber);
  const [header] = headerIds.map(id => readings.get(id));
  requirePlan(headerIds.length === 1 && header?.kind === 'table_header' && header.regionId === table.regionId,
    'header-outside-selected-table');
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
  const summaryIds=new Set(ruled?table.nonRecordBlocks?.map(block=>block.id):[]);
  for (const id of closingIds) {
    const region = regions.get(id), block = readings.get(id);
    if (region) {
      requirePlan(validBox(region.bboxPt,size) && region.bboxPt[1] >= tableBottom-.35,'closing-region-overlaps-table');
      closingRegionIds.add(id);
    } else if (block?.kind === 'table_non_record' && block.regionId === table.regionId && (!ruled||summaryIds.has(block.id))) {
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
  let headerPolicy=form.kind==='fixed_form'?'repeat_on_continuation':'review';
  let footerPolicy=form.footerRegionIds.length?'repeat_on_continuation':'last_page_only';
  if(measured){
    requirePlan([measured.pageHeader,measured.tableHeader,measured.pageFooter].every(policy=>policy!=='review'),
      'unconfirmed-source-page-bands');
    headerPolicy=measured.pageHeader==='first_page_only'&&!measured.first?'none':measured.pageHeader;
    footerPolicy=measured.pageFooter==='last_page_only'&&!measured.last?'none':measured.pageFooter;
    form.bandEvidence=measured;
  }else if(decision.sourceBands?.basis==='review'){
    requirePlan(form.kind!=='fixed_form','unconfirmed-source-page-bands');
  }else if(decision.sourceBands){
    form.bandEvidence=decision.sourceBands;
  }
  const upper = {bboxPt:null,blocks:[],regions:[],policy:headerPolicy};
  const closing = {bboxPt:null,blocks:[],regions:[],policy:footerPolicy};
  for (const region of regions.values()) {
    if (region.id === table.regionId) continue;
    if (closingRegionIds.has(region.id)||((ruled||measured)&&region.bboxPt[1]>=tableBottom-.35)) closing.regions.push(region);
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
    if (block.kind === 'table_non_record' && block.regionId === table.regionId && (!ruled||summaryIds.has(block.id))) {
      requirePlan(!ruled||bboxPt[0]>=tableLeft-.5&&bboxPt[2]<=tableRight+.5&&
        bboxPt[1]>=Math.max(...records.map(record=>record.bboxPt[3]))&&bboxPt[3]<=tableBottom+.5,'summary-outside-table-tail');
      summary.push({...metadata,policy:measured||summaryTargets.has(block.id) ? 'last_page_only' : 'review',lines:visualLines(take(block.textIds))});
    } else if (closingRegionIds.has(block.regionId)||((ruled||measured)&&bboxPt[1]>=tableBottom-.35)) {
      closing.blocks.push({...metadata,lines:visualLines(take(block.textIds))});
    } else if (bboxPt[3] <= tableTop+.35) {
      upper.blocks.push({...metadata,lines:visualLines(take(block.textIds))});
    } else {
      unknownReadingBlockIds.push(block.id);
    }
  }
  const upperParts = [...upper.regions,...upper.blocks], closingParts = [...closing.regions,...closing.blocks];
  if(measured){
    requirePlan(headerPolicy!=='none'||!upper.blocks.length,'observed-missing-header-contradiction');
    requirePlan(footerPolicy!=='none'||!closing.blocks.length,'observed-missing-footer-contradiction');
  }
  if (upperParts.length) upper.bboxPt = boxOf(upperParts);
  if (closingParts.length) closing.bboxPt = boxOf(closingParts);
  const unresolved = records.flatMap(record => record.cells.filter(cell => cell.status === 'unresolved')
    .map(cell => ({recordId:record.sourceId,columnId:cell.sourceColumnId})));
  return {status:'planned',page:{pageNumber,sizePt:size},
    table:{sourceRegionId:table.regionId,sourceId:table.id,basis:table.basis,bboxPt:table.bboxPt,bodyEndPt:table.bodyEnd.yPt,columns,
      sourceHeadingId:header.id,records,summary,columnGuides:table.columnGuides,
      ...(measured?{repeatHeading:measured.tableHeader==='repeat_on_continuation'}:{})},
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
