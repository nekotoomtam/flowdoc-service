import {randomUUID} from 'node:crypto';

const sizes = {Letter:[612,792], A4:[210*72/25.4,297*72/25.4]};
const round = value => Math.round(value*1000)/1000;
const pt = value => ({value:round(value),unit:'pt'});
const floorPt = value => ({value:Math.floor(value*1000)/1000,unit:'pt'});
const object = fields => ({type:'object',fields});
// Allow minor font-metric drift in measured form bands.
const bandTolerancePt = .35;
const formBandSize = height => ({mode:'content',minHeight:pt(height),maxHeight:pt(height+bandTolerancePt)});
const fallbackWidth = text => Array.from(text).reduce((sum,char)=>{
  if(/\p{Mark}/u.test(char))return sum;
  return sum+(/[\s.,:;|!'ilI]/.test(char)?.28:/[MW@%]/.test(char)?.93:/[A-Z\d]/.test(char)?.64:.56);
},0);

function paperFor(size) {
  for(const [name,dimensions] of Object.entries(sizes)) {
    const portrait = size.every((n,i)=>Math.abs(n-dimensions[i])<1);
    if(portrait)return {name,orientation:'portrait',width:dimensions[0],height:dimensions[1]};
    if(size.every((n,i)=>Math.abs(n-dimensions[1-i])<1))return {name,orientation:'landscape',width:dimensions[1],height:dimensions[0]};
  }
}

function rgb(style) {
  return style?.inkRgb?.map(n=>Math.max(0,Math.min(255,Math.round(n))).toString(16).padStart(2,'0')).join('') ?? '000000';
}

export function composePlannedPage(plan, core, {embedTableAnchor=true}={}) {
  if(plan.status!=='planned')return plan;
  const {table,upper,closing,form,graphics,relationships}=plan;
  const paper=paperFor(plan.page.sizePt);
  const measured=form?.bandEvidence?.basis==='observed';
  const omitHeader=measured&&upper.policy==='none';
  if(!paper || !omitHeader&&!upper.bboxPt || !measured&&!table.summary.length || table.summary.some(block=>block.policy!=='last_page_only') ||
    plan.review.unknownReadingBlockIds.length || plan.review.unassignedTextIds.length || plan.review.unresolved.length) {
    return {status:'review',reasons:['A complete bounded page and resolved table cells are required for the draft.'],review:plan.review};
  }
  const {width:pageWidth,height:pageHeight}=paper;
  const [left,tableTop,right,tableBottom]=table.bboxPt;
  const fixedHeader=upper.policy==='repeat_on_continuation';
  const fixedFooter=closing.policy==='repeat_on_continuation';
  const top=omitHeader?tableTop:Math.max(0,Math.floor(Math.min(upper.bboxPt[1],...graphics.images.map(image=>image.bboxPt[1]))-5));
  const bottom=Math.min(pageHeight,Math.ceil(Math.max(tableBottom,closing.bboxPt?.[3]??0)+5));
  const templateId=randomUUID(),docKey='pdf-structure-'+templateId,sectionKey='importedPage',endingAreaId='endingForm';
  const globalFields={},assetBindings={},assetCopies=[], fields={},sectionData={},styleMap={},styles={}, fixedFields=new Map();
  const sourceStyles=new Map(plan.styles.map(style=>[style.id,style]));
  let sequence=0;
  const next=()=>`n${++sequence}`;
  const ruled=table.basis==='ruled_heading';
  const fontSize = line=>{
    const size=sourceStyles.get(line?.runs[0]?.styleId)?.fontSizePt ?? 8;
    if(!ruled)return Math.max(2,size);
    // The source font can be narrower than the render fallback. Preserve the measured
    // ink box rather than giving nearby positioned rows wrapping text.
    const [l,t,r,b]=line.bboxPt;
    const units=fallbackWidth(line.text);
    return Math.max(2,Math.min(size,(b-t)/1.3,(r-l+1)/Math.max(.5,units)));
  };
  // Bundled Sarabun metrics in em, as used by the Core preview and PDF renderer.
  const fontAscent = 1.068;
  const fontBox = 1.3;
  const lineHeight = line=>Math.ceil(fontSize(line)*fontBox*1000)/1000;
  const baselineOffset = (line,height)=>height/2+round(fontSize(line))*(fontAscent-fontBox/2);
  const blockTop = line => round((line.baselinePt??line.bboxPt[3]-fontSize(line)*.208)-fontSize(line)*fontAscent);
  function splitAlongGaps(line){
    const groups=[];
    for(const run of line.runs){
      const previous=groups.at(-1)?.at(-1);
      if(!previous || run.bboxPt[0]-previous.bboxPt[2] > fontSize(line)*.85)groups.push([]);
      groups.at(-1).push(run);
    }
    if(groups.length===1)return [line];
    return groups.map(runs=>({...line,text:runs.map(run=>run.text).join('').trim(),runs,
      textIds:[...new Set(runs.map(run=>run.sourceTextId))],bboxPt:[Math.min(...runs.map(run=>run.bboxPt[0])),
        Math.min(...runs.map(run=>run.bboxPt[1])),Math.max(...runs.map(run=>run.bboxPt[2])),Math.max(...runs.map(run=>run.bboxPt[3]))]}));
  }
  const linesIn = blocks => blocks.flatMap(block=>block.lines.flatMap(splitAlongGaps));
  const upperLines=linesIn(upper.blocks), summaryLines=linesIn(table.summary), closingLines=linesIn(closing.blocks);
  const endingLines=fixedFooter?summaryLines:[...summaryLines,...closingLines];
  const endingBottom=fixedFooter?tableBottom:bottom;
  const closingStart=Math.min(closing.bboxPt?.[1]??tableBottom,...endingLines.map(blockTop));
  const sameIds=(a,b)=>a.length===b.length&&a.every(id=>b.includes(id));
  for(const pair of relationships.filter(item=>item.kind==='label_value_candidate')){
    const label=upperLines.find(line=>sameIds(line.textIds,pair.labelTextIds));
    const value=upperLines.find(line=>sameIds(line.textIds,pair.toIds));
    if(!label||!value||fixedFields.has(value))continue;
    const key=`field${fixedFields.size+1}`;
    fields[key]={type:'string',label:label.text,allowEmpty:true};
    sectionData[key]=value.text;
    fixedFields.set(value,key);
  }

  function styleFor(line,height,size=fontSize(line)){
    const source=sourceStyles.get(line?.runs[0]?.styleId);
    const sourceWeight=source?.fontWeight;
    const bold=sourceWeight==='bold'||(typeof sourceWeight==='number'&&sourceWeight>=600)||/\bbold\b/i.test(source?.fontFamily??'');
    const style={fontFamilyKey:'sarabun',fontWeight:bold?'bold':'normal',fontSize:pt(size),lineHeightPt:height,color:rgb(source)};
    const identity=JSON.stringify(style);
    if(!styleMap[identity]){
      styleMap[identity]=`s${Object.keys(styles).length+1}`;
      styles[styleMap[identity]]=style;
    }
    return styleMap[identity];
  }
  function node(graph,type,content){const id=next();graph[id]={id,type,...content};return id;}
  function phrase(graph,line,{align='left',height=lineHeight(line),field,scope='section'}={}){
    const leafId=next();
    const children=field?[{id:leafId,type:'field-ref',scope,key:field}]:[{id:leafId,type:'text',text:line.text}];
    return node(graph,'text-block',{role:{role:'paragraph'},props:{textStyleId:styleFor(line,height),textAlign:align},children});
  }
  function newTable(graph,xEdges,rowIds,props={}){
    return node(graph,'table',{props:{headerRowCount:0,repeatHeaderRows:false,borderStyle:'none',...props},
      columns:xEdges.slice(1).map((x,index)=>({width:pt(x-xEdges[index])})),rowIds});
  }
  function cell(graph,columnIndex,children,{left=0,top=0,right=0,bottom=0,colSpan=1,rowSpan=1}={}){
    return node(graph,'table-cell',{props:{columnIndex,...(colSpan>1?{colSpan}:{}),...(rowSpan>1?{rowSpan}:{}),
      padding:{left:pt(left),top:pt(top),right:pt(right),bottom:pt(bottom)}},childIds:children});
  }
  function imageNode(graph,item){
    const ref=graphics.assets.find(asset=>asset.id===item.assetId);
    if(!ref || !/^[A-Za-z0-9][A-Za-z0-9_-]*\.png$/.test(ref.fileName))throw Error('Unsupported source image reference');
    const [x,y,r,b]=item.bboxPt;
    const key=`asset${assetCopies.length+1}`;
    assetBindings[key]=randomUUID();
    assetCopies.push({key,sourceFile:ref.fileName,sourceId:item.id,paintedWidthPt:r-x,paintedHeightPt:b-y});
    globalFields[key]={type:'image'};
    const id=node(graph,'image',{props:{width:pt(r-x),height:pt(b-y),align:'left',source:{scope:'global',key}}});
    return {id,x,y,r,b,sourceId:item.id};
  }

  // Place static band contents on a layout grid with no printed borders. The
  // source strokes are tracked independently from these positioning cells.
  function band(lines,images,start,end,trimBlank=0){
    const graph={};
    const gutter=0.5;
    const shapes=[...lines.map(line=>{
      const [x,,r]=line.bboxPt;
      const y=Math.max(start,blockTop(line));
      const height=lineHeight(line);
      return {id:phrase(graph,line,{height,field:fixedFields.get(line)}),line,x:Math.max(left+gutter,x),y,
        r:Math.min(right, r+Math.max(4,(r-x)*.06)),b:y+height,sourceId:line.textIds.join(',')};
    }),...images.map(item=>imageNode(graph,item))].map(shape=>({...shape,x:round(shape.x),y:round(shape.y),r:round(shape.r),b:round(shape.b)}));
    if(ruled){
      // Some PDFs describe vertically adjacent lines with intersecting word boxes.
      // Fit those lines to the measured row pitch before assigning horizontal lanes.
      for(const shape of shapes.filter(item=>item.line)){
        const originalHeight=shape.b-shape.y;
        for(const next of shapes.filter(item=>item.line)){
          const gap=next.y-shape.y;
          if(gap>=originalHeight*.55&&gap<originalHeight&&Math.min(next.r,shape.r)-Math.max(next.x,shape.x)>3){
            shape.b=Math.min(shape.b,next.y);
          }
        }
        const height=round(shape.b-shape.y);
        if(height<originalHeight)graph[shape.id].props.textStyleId=styleFor(shape.line,height,
          Math.min(fontSize(shape.line),height/1.31));
      }
    }
    for(const shape of shapes){
      if(shape.y<start-.01||shape.b>end+.01||shape.x<left+gutter-.01||shape.r>right+.01)throw Error('A source item exceeds its band');
      for(const other of shapes){
        if(other===shape||other.y>=shape.b||other.b<=shape.y)continue;
        if(other.x>shape.x&&other.x<shape.r)shape.r=other.x;
        if(other.x===shape.x&&other.y>shape.y&&other.y<shape.b)shape.b=other.y;
      }
      if(shape.r<=shape.x||shape.b<=shape.y)throw Error('Unsupported overlapping source items');
    }
    const stops=values=>[...new Set(values.map(round))].sort((a,b)=>a-b);
    const xs=stops([left,left+gutter,right,...shapes.flatMap(shape=>[shape.x,shape.r])]);
    // Consume only trailing blank space before the band minimum restores the physical height.
    const gridEnd=Math.max(start,end-trimBlank,...shapes.map(shape=>shape.b));
    const ys=stops([start,gridEnd,...shapes.flatMap(shape=>[shape.y,shape.b])]);
    const starts=ys.slice(1).map(()=>[]);
    const occupied=starts.map(()=>Array(xs.length-1).fill(false));
    function place(y,x,h,w,children=[],padBottom=0){
      for(let row=y;row<y+h;row++)for(let column=x;column<x+w;column++){
        if(occupied[row][column])throw Error('Overlapping positions need review');
        occupied[row][column]=true;
      }
      starts[y].push({x,id:cell(graph,x,children,{rowSpan:h,colSpan:w,bottom:padBottom})});
    }
    for(let y=0;y<starts.length;y++)place(y,0,1,1,[],ys[y+1]-ys[y]);
    for(const shape of shapes){
      const x=xs.indexOf(shape.x), y=ys.indexOf(shape.y);
      place(y,x,ys.indexOf(shape.b)-y,xs.indexOf(shape.r)-x,[shape.id]);
    }
    for(let y=0;y<starts.length;y++)for(let x=1;x<xs.length-1;){
      if(occupied[y][x]){x++;continue;}
      let last=x+1;
      while(last<xs.length-1&&!occupied[y][last])last++;
      place(y,x,1,last-x);
      x=last;
    }
    const rows=starts.map(start=>node(graph,'table-row',{props:{allowBreak:false},cellIds:start.sort((a,b)=>a.x-b.x).map(item=>item.id)}));
    return {rootIds:[newTable(graph,xs,rows)],nodes:graph};
  }

  const fixedImages=graphics.images.filter(img=>img.zones.includes('upper'));
  const endingImages=graphics.images.filter(img=>img.zones.includes('closing'));
  if(graphics.images.length!==fixedImages.length+endingImages.length ||
    omitHeader&&fixedImages.length || measured&&closing.policy==='none'&&endingImages.length){
    return {status:'review',reasons:['An image is in a flowing region or crosses band boundaries.']};
  }
  const hasEnding=!measured||endingLines.length>0||!fixedFooter&&endingImages.length>0;
  let headerFragment, endingFragment, footerFragment;
  try{
    if(!omitHeader)headerFragment=band(upperLines,fixedImages,top,tableTop,fixedHeader?bandTolerancePt:0);
    if(hasEnding)endingFragment=band(endingLines,fixedFooter?[]:endingImages,closingStart,endingBottom);
    if(fixedFooter)footerFragment=band(closingLines,endingImages,tableBottom,bottom,bandTolerancePt);
  }catch(error){return {status:'review',reasons:[error.message]};}

  const graph={};
  const columns=table.columns;
  const headings=columns.map(col=>col.heading.lines.map(line=>line.text).join(' '));
  const headingTop=Math.min(...columns.flatMap(col=>col.heading.lines.map(blockTop)));
  const firstRecordTop=Math.min(...table.records[0].cells.flatMap(entry=>entry.lines.map(blockTop)));
  let headingNodeId;
  const headingCells=columns.map((column,index)=>{
    const children=column.heading.lines.map(line=>phrase(graph,line));
    const line=column.heading.lines[0];
    if(!headingNodeId&&blockTop(line)===headingTop)headingNodeId=children[0];
    const topPad=Math.max(0,blockTop(line)-tableTop);
    const contentHeight=column.heading.lines.reduce((sum,item)=>sum+lineHeight(item),0);
    return cell(graph,index,children,{top:topPad,bottom:Math.max(0,firstRecordTop-tableTop-topPad-contentHeight),
      left:Math.max(0,line.bboxPt[0]-column.leftPt)});
  });
  const rowFields={},rowData=table.records.map(()=>({}));
  const sourceY = line=>line.baselinePt??line.bboxPt[1];
  const recordStarts=table.records.map(record=>Math.min(...record.cells.flatMap(cell=>cell.lines.slice(0,1).map(sourceY))));
  const firstLines=columns.map((_,index)=>{
    const recordIndex=table.records.findIndex(record=>record.cells[index].lines.length);
    const line=table.records[recordIndex]?.cells[index].lines[0];
    const inset=line?sourceY(line)-recordStarts[recordIndex]:0;
    return {line,inset:inset<=bandTolerancePt?0:inset};
  });
  const firstHeight=Math.max(...firstLines.flatMap(({line})=>line?[lineHeight(line)]:[]));
  const firstBaseline=Math.max(...firstLines.flatMap(({line})=>line?[baselineOffset(line,firstHeight)]:[]));
  const recordCells=columns.map((column,index)=>{
    const observed=table.records.map(record=>record.cells[index]);
    const example=observed.find(item=>item.lines.length);
    const mode=example?.alignment.mode;
    const align=['left','right','center'].includes(mode)?mode:'left';
    const lineCount=Math.max(1,...observed.map(item=>item.lines.length));
    const children=[];
    for(let lineIndex=0;lineIndex<lineCount;lineIndex++){
      const key=`col${index+1}${lineIndex?`Line${lineIndex+1}`:''}`;
      const reference=example?.lines[lineIndex]??example?.lines[0]??column.heading.lines[0];
      rowFields[key]={type:'string',label:lineIndex?`${headings[index]} (${lineIndex+1})`:headings[index],allowEmpty:true};
      for(const [rowIndex,item] of observed.entries())rowData[rowIndex][key]=item.lines[lineIndex]?.text??'';
      const nextLine=example?.lines[lineIndex+1];
      const naturalHeight=lineHeight(reference);
      const height=ruled&&lineIndex===0?firstHeight:naturalHeight;
      const leading=!ruled&&nextLine?Math.max(height,nextLine.bboxPt[1]-reference.bboxPt[1]):height;
      children.push(phrase(graph,reference,{field:key,scope:'item',height:leading,align}));
      if(ruled&&nextLine){
        // Keep the measured baseline pitch as separate whitespace. Leading on
        // the text itself centers the glyphs and shifts the current baseline.
        const gap=round(sourceY(nextLine)-sourceY(reference)+baselineOffset(reference,height)
          -baselineOffset(nextLine,lineHeight(nextLine))-height);
        if(gap>0)children.push(node(graph,'text-block',{role:{role:'paragraph'},
          props:{textStyleId:styleFor(reference,gap)},children:[]}));
      }
    }
    const [x,,r]=example?.lines[0]?.bboxPt??[column.leftPt,0,column.rightPt];
    const centerOffset=(x+r-column.leftPt-column.rightPt)/2;
    const {line:firstLine,inset}=firstLines[index];
    const topPad=ruled&&firstLine?1+firstBaseline-baselineOffset(firstLine,firstHeight)+inset:1;
    return cell(graph,index,children,{top:topPad,bottom:1,
      left:align==='left'?Math.max(0,x-column.leftPt):align==='center'?Math.max(0,2*centerOffset):0,
      right:align==='right'?Math.max(0,column.rightPt-r):align==='center'?Math.max(0,-2*centerOffset):0});
  });
  const headingRow=node(graph,'table-row',{props:{allowBreak:false},cellIds:headingCells});
  const recordRow=node(graph,'table-row',{props:{allowBreak:false},cellIds:recordCells});
  const topStroke=graphics.strokes.find(stroke=>{
    const [x0,y0,x1,y1]=stroke.bboxPt;
    return y0===y1&&Math.abs(y0-tableTop)<.35&&x0<=left+.35&&x1>=right-.35;
  });
  const tableNodeId=newTable(graph,[left,...columns.map(column=>column.rightPt)],[headingRow,recordRow],
    {headerRowCount:1,repeatHeaderRows:table.repeatHeading??true,...(embedTableAnchor&&topStroke?{borders:{top:{style:topStroke.style.pattern==='dashed'?'dashed':'single',
      width:pt(Math.max(.125,topStroke.style.widthPt??.5)),color:rgb(topStroke.style)}}}:{})});
  fields.cargo={type:'array',label:'Table records',items:object(rowFields)};
  const rootIds=[tableNodeId];
  if(hasEnding){
    fields[endingAreaId]={type:'area',areaId:endingAreaId,label:'Closing'};
    rootIds.push(node(graph,'area',{props:{areaId:endingAreaId,verticalAlign:'bottom'}}));
  }
  const definition={schemaVersion:1,nodeModelVersion:20,version:1,templateId,docKey,name:'PDF structure preview',
    book:{contentSlot:'body',defaultPageLayoutId:'source'},
    // Independent rounding of the right margin must not make the measured grid wider than the paper.
    pageLayouts:{source:{page:{size:paper.name,orientation:paper.orientation,margin:{left:pt(left),right:floorPt(pageWidth-right),
      top:pt(top),bottom:pt(pageHeight-bottom)}}}},
    styles,examples:[],globalSchema:object(globalFields),
    sections:[{id:randomUUID(),sectionKey,label:'Imported page',nameBase:'Imported page',inputSchema:object(fields),
      headerMode:omitHeader?'none':fixedHeader?'all':'first',
      ...(!omitHeader?{header:{inputSchema:object({}),baseTextStyleId:Object.keys(styles)[0],fragment:headerFragment,
        sizing:fixedHeader?formBandSize(tableTop-top):{mode:'content',minHeight:pt(tableTop-top)}}}:{}),
      ...(fixedFooter?{footerMode:'all',footer:{inputSchema:object({}),baseTextStyleId:Object.keys(styles)[0],
        fragment:footerFragment,sizing:formBandSize(bottom-tableBottom)}}:{}),
      source:{kind:'authored',fragment:{rootIds,nodes:graph},repeats:[
        {tableId:tableNodeId,rowTemplateId:recordRow,source:{scope:'section',key:'cargo'}}]}}],
    areaFormats:hasEnding?{closing:{key:'closing',ownerAreaId:endingAreaId,inputSchema:object({}),fragment:endingFragment,repeats:[]}}:{}};
  const sampleRequest={docKey,version:1,data:assetBindings,sections:[{sectionKey,instanceKey:`source-page-${plan.page.pageNumber}`,
    data:{...sectionData,cargo:rowData,...(hasEnding?{[endingAreaId]:[{format:'closing',data:{}}]}:{})}}]};
  const validation=core.validateTemplate(definition);
  if(!validation.ok)return {status:'review',reasons:['Core rejected the draft.'],issues:validation.issues};
  const prepared=core.prepareGeneration(validation.value,sampleRequest);
  if(!prepared.ok)return {status:'review',reasons:['Core rejected the sample.'],issues:prepared.issues};
  const composition=core.composeDocument(validation.value,prepared.value);
  if(!composition.ok)return {status:'review',reasons:['Core rejected composition.'],issues:composition.issues};
  const limitations=[...(measured?[]:['Page bands are provisional for a single source page.']),
    'Source word boxes guide layout. Source fonts and glyph baselines are approximated by the available font.',
    'Source strokes are a measured rendering layer, independent of the editable Model 20 graph.'];
  return {status:'preview',draft:{definition,sampleRequest,assetBindings,limitations}, assetCopies,
    proof:{pageSize:plan.page.sizePt,columns:headings,sourceTableId:table.sourceRegionId??table.sourceId,sourceHeadingId:table.sourceHeadingId,
      sourceRecordIds:table.records.map(record=>record.sourceId),sourceSummaryIds:table.summary.map(block=>block.sourceId),
      form:measured?{...form,bandVisibility:{upper:omitHeader?'none':fixedHeader?'all':'first',
        closing:closing.policy==='none'?'none':fixedFooter?'all':'last'}}:form,
      sourceClosingIds:closing.regions.map(region=>region.id),strokes:graphics.strokes,tableBoxPt:table.bboxPt,tableNodeId,headingNodeId,
      ...(hasEnding?{endingAreaId}:{}),
      anchors:{topMarginPt:top,bottomMarginPt:pageHeight-bottom,topHeadingTextPt:headingTop,closingStartPt:closingStart,sourceEndPt:bottom},
      sourceTextItems:[...upperLines,...summaryLines,...closingLines,...columns.flatMap(column=>column.heading.lines),
        ...table.records.flatMap(record=>record.cells.flatMap(cell=>cell.lines))].reduce((count,line)=>count+line.textIds.length,0),
      review:plan.review,limitations}};
}
