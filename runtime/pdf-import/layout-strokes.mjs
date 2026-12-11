const EDGE_TOLERANCE_PT = 0.35;
const CORE_HAIRLINE_WIDTH_PT = 0.5;
// The composer accepts standard paper dimensions reported to whole PDF points.
const PAGE_SIZE_TOLERANCE_PT = 1;

const close = (left,right,tolerance = EDGE_TOLERANCE_PT) => Math.abs(left-right) <= tolerance;
const near = (value,min,max) => value >= min-EDGE_TOLERANCE_PT && value <= max+EDGE_TOLERANCE_PT;
const borderBox = border => [border.x1Pt,border.y1Pt,border.x2Pt,border.y2Pt];
const rgbHex = rgb => rgb.map(value => value.toString(16).padStart(2,'0')).join('').toUpperCase();

function matchesNode(entry,nodeId) {
  if (!nodeId) return false;
  return [entry.nodeId,entry.sourceId].some(value => value === nodeId || value?.endsWith(`~${nodeId}`));
}

function nativeTopBorder(proof,page) {
  const [left,,right] = proof.tableBoxPt;
  return (page.borders??[]).filter(border => {
    const [x1,y1,x2,y2] = borderBox(border);
    return matchesNode(border,proof.tableNodeId) && close(y1,y2)
      && close(Math.min(x1,x2),left) && close(Math.max(x1,x2),right);
  }).sort((left,right) => left.y1Pt-right.y1Pt)[0];
}

function continuationTop(proof,page,nativeTop) {
  const [,sourceTop,,sourceBottom] = proof.tableBoxPt;
  if (nativeTop) return {yPt:nativeTop.y1Pt,basis:'native-table-border'};

  const lineTops = (page.lines??[]).filter(line => matchesNode(line,proof.headingNodeId)).map(line => line.yPt);
  const commandTops = (page.commands??[]).filter(command => matchesNode(command,proof.headingNodeId)).map(command => command.bounds?.yPt);
  const tops = [...lineTops,...commandTops].filter(Number.isFinite);
  if (tops.length && near(proof.anchors.topHeadingTextPt,sourceTop,sourceBottom)) {
    return {yPt:Math.min(...tops)-(proof.anchors.topHeadingTextPt-sourceTop),basis:'observed-heading'};
  }
  return {yPt:null,basis:'unresolved-heading'};
}

function sourceKind(box,table) {
  const [x1,y1,x2,y2] = box;
  const [left,top,right,bottom] = table;
  if (x1 === x2 && (close(x1,left) || close(x1,right)) && y1 <= top+EDGE_TOLERANCE_PT && y2 >= bottom-EDGE_TOLERANCE_PT) {
    return 'side';
  }
  if (y1 === y2 && close(y1,top) && Math.min(right,x2) > Math.max(left,x1)) return 'table-top';
  if (y1 >= bottom-EDGE_TOLERANCE_PT) return 'closing';
  if (y2 <= top+EDGE_TOLERANCE_PT || (y1 < top && (x2 <= left || x1 >= right))) return 'upper';
  return 'body';
}

function placements(box,kind,showUpper,showClosing,top,bodyBottom,table) {
  const [x1,y1,x2,y2] = box;
  const [,sourceTop,,bottom] = table;
  switch (kind) {
    case 'side':
      if (top === null || top >= bottom) return [];
      return [{zone:'side',bboxPt:[x1,showUpper?y1:top,x2,showClosing?y2:bodyBottom]}];
    case 'table-top': {
      if (top === null || top >= bottom) return [];
      const dy = top-sourceTop;
      return [{zone:kind,bboxPt:[x1,y1+dy,x2,y2+dy]}];
    }
    case 'upper':
      return showUpper?[{zone:kind,bboxPt:box}]:[];
    case 'closing':
      return showClosing?[{zone:kind,bboxPt:box}]:[];
    default:
      return [];
  }
}

function sameBox(left,right,tolerance) {
  const reverse = [right[2],right[3],right[0],right[1]];
  return left.every((value,index) => close(value,right[index],tolerance))
    || left.every((value,index) => close(value,reverse[index],tolerance));
}

function insidePage(box,width,height) {
  if (!Array.isArray(box) || box.length !== 4) return false;
  const [x1,y1,x2,y2] = box;
  return box.every(Number.isFinite) && x1 >= 0 && x2 >= x1 && x2 <= width
    && y1 >= 0 && y2 >= y1 && y2 <= height && (x1 !== x2 || y1 !== y2);
}

function continuationBottom(proof,page,top,isLast) {
  const [left,,right,sourceBottom] = proof.tableBoxPt;
  if (isLast || top === null) return sourceBottom;
  const printBottom = proof.anchors.sourceEndPt ?? (page.heightPt-(proof.anchors.bottomMarginPt??0));
  const contentBottom = (page.lines??page.commands??[]).reduce((bottom,line) => {
    const {xPt,yPt,widthPt,heightPt} = line.bounds??line;
    if (yPt < top || xPt < left-EDGE_TOLERANCE_PT || xPt+widthPt > right+EDGE_TOLERANCE_PT
      || ![xPt,yPt,widthPt,heightPt].every(Number.isFinite)) return bottom;
    return Math.max(bottom,yPt+heightPt);
  },sourceBottom);
  return Math.max(sourceBottom,Math.min(printBottom,contentBottom));
}

// Project source paint onto existing preview pages after Core lays out content.
// Body strokes without a corresponding placement are recorded for review.
export function projectMeasuredStrokes(proof,pages) {
  const [width,height] = proof.pageSize;
  const table = proof.tableBoxPt;
  if (!(width > 0 && height > 0 && insidePage(table,width,height))) throw new Error('Invalid measured table geometry');
  if (pages.some(page => !close(page.widthPt,width,PAGE_SIZE_TOLERANCE_PT) || !close(page.heightPt,height,PAGE_SIZE_TOLERANCE_PT))) {
    throw new Error('Preview and source page sizes differ');
  }

  const seenIds = new Set();
  const warnings = [];
  const warn = (code,details) => warnings.push({code,...details});
  const measured = [];
  for (const stroke of proof.strokes) {
    const {id,bboxPt,style} = stroke;
    if (typeof id !== 'string' || !id || seenIds.has(id)) throw new Error('Invalid measured stroke ID');
    seenIds.add(id);
    if (stroke.sourceType !== 'pdf_native' || style?.basis !== 'exact') {
      warn('stroke-is-not-native-exact',{sourceId:id});
      continue;
    }
    if (!insidePage(bboxPt,width,height) || (bboxPt[0] !== bboxPt[2] && bboxPt[1] !== bboxPt[3])) {
      warn('stroke-geometry-unsupported',{sourceId:id});
      continue;
    }
    if (!['solid','dashed'].includes(style.pattern) || !Number.isFinite(style.widthPt) || style.widthPt < 0
      || (style.inkRgb != null && (style.inkRgb.length !== 3 || !style.inkRgb.every(value => Number.isInteger(value) && value >= 0 && value <= 255)))) {
      warn('stroke-style-unavailable',{sourceId:id});
      continue;
    }
    const widthPt = style.widthPt || CORE_HAIRLINE_WIDTH_PT;
    const color=style.inkRgb==null?'000000':rgbHex(style.inkRgb);
    if(style.inkRgb==null)warn('stroke-color-approximated',{sourceId:id,previewColor:color});
    const border = {nodeId:`measured-stroke~${id}`,widthPt,color,style:style.pattern === 'dashed'?'dashed':'single'};
    const dashPatternPt = border.style === 'dashed'?[3*widthPt,2*widthPt]:null;
    if (!style.widthPt) warn('hairline-width-approximated',{sourceId:id,sourceWidthPt:style.widthPt,previewWidthPt:widthPt});
    if (dashPatternPt && (style.dashPatternPt?.length !== dashPatternPt.length
      || !dashPatternPt.every((value,index) => close(value,style.dashPatternPt[index],0.001)))) {
      warn('dash-metric-approximated',{sourceId:id,sourceDashPatternPt:style.dashPatternPt,previewDashPatternPt:dashPatternPt});
    }
    measured.push({id,bboxPt,kind:sourceKind(bboxPt,table),border});
  }

  const strokeProof = [];
  const mapped = new Set();
  const projectedPages = pages.map((page,index) => {
    const {upper,closing}=proof.form?.bandVisibility??{};
    const showUpper = upper ? upper==='all'||upper==='first'&&index===0 : index===0||proof.form?.kind==='fixed_form';
    const showClosing = closing ? closing==='all'||closing==='last'&&index===pages.length-1 :
      index===pages.length-1 || !!proof.form?.footerRegionIds?.length;
    const nativeTop = nativeTopBorder(proof,page);
    const top = showUpper ? {yPt:table[1],basis:'source-table-box'} : continuationTop(proof,page,nativeTop);
    if (!Number.isFinite(top.yPt) || top.yPt < 0 || top.yPt >= table[3]) {
      warn('continuation-table-top-unresolved',{page:index+1});
      top.yPt = null;
    }
    const bodyBottom = continuationBottom(proof,page,top.yPt,showClosing);
    const original = page.borders??[];
    const strokes = [];
    const addedBorders = [];
    let replacedNativeTop = false;
    for (const {id,bboxPt,kind,border} of measured) {
      const isTableEdge=upper&&kind==='closing'&&close(bboxPt[1],table[3])&&close(bboxPt[3],table[3]);
      const retainSingle=pages.length===1&&(!upper||kind==='body');
      const pageParts = isTableEdge ? [{zone:kind,bboxPt:[bboxPt[0],bodyBottom,bboxPt[2],bodyBottom]}] :
        retainSingle?[{zone:kind,bboxPt}]:placements(bboxPt,kind,showUpper,showClosing,top.yPt,bodyBottom,table);
      for (const part of pageParts) {
        const [x1Pt,y1Pt,x2Pt,y2Pt] = part.bboxPt;
        if (!insidePage(part.bboxPt,page.widthPt,page.heightPt)) {
          warn('projected-stroke-outside-page',{sourceId:id,page:index+1});
          continue;
        }
        const reused = original.find(existing => sameBox(part.bboxPt,borderBox(existing),0.001)
          && (existing.style??'single') === border.style && close(existing.widthPt,border.widthPt,0.001)
          && existing.color?.replace(/^#/,'').toUpperCase() === border.color);
        let replacedAnchor = false;
        if (!reused) {
          if (kind === 'table-top' && nativeTop && close(x1Pt,Math.min(nativeTop.x1Pt,nativeTop.x2Pt))
            && close(x2Pt,Math.max(nativeTop.x1Pt,nativeTop.x2Pt))) {
            replacedNativeTop = true;
            replacedAnchor = true;
          }
          addedBorders.push({...border,x1Pt,y1Pt,x2Pt,y2Pt});
        }
        strokes.push({sourceId:id,borderNodeId:reused?.nodeId??border.nodeId,zone:part.zone,bboxPt:part.bboxPt,
          style:border.style,widthPt:border.widthPt,color:border.color,reused:!!reused,...(replacedAnchor?{replacedNativeTop:true}:{})});
        mapped.add(id);
      }
    }
    strokeProof.push({page:index+1,tableTop:top,tableBottomPt:bodyBottom,strokes});
    return {...page,borders:[...original.filter(border => !replacedNativeTop || border !== nativeTop),...addedBorders]};
  });

  for (const {id,kind} of measured) {
    if (!mapped.has(id)) warn('source-stroke-unmapped',{sourceId:id,zone:kind});
  }
  return {pages:projectedPages,strokeProof,warnings};
}

/** /** Apply each measured page plan to the body pages of its section instances. */
export function projectImportedLayout(layout,pages,sections){
  const definitions=new Map((layout.pages??[layout]).map(proof=>[proof.sectionDefinitionId,proof]));
  const bySection=new Map();
  for(const {definitionId,sectionId} of sections){
    const proof=definitions.get(definitionId);
    if(proof)bySection.set(sectionId,{proof,indices:[]});
  }
  pages.forEach((page,index)=>{
    if(!page.pageRole||page.pageRole==='body')bySection.get(page.sectionId)?.indices.push(index);
  });
  const result=[...pages],warnings=[];
  for(const {indices,proof} of bySection.values()){
    if(!indices.length)continue;
    const projected=projectMeasuredStrokes(proof,indices.map(index=>pages[index]));
    indices.forEach((index,offset)=>{result[index]=projected.pages[offset];});
    warnings.push(...projected.warnings);
  }
  return {pages:result,warnings};
}
