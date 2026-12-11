const tolerance = .35;
const close = (a,b) => Math.abs(a-b) <= tolerance;
const overlap = (a0,a1,b0,b1) => Math.min(a1,b1)-Math.max(a0,b0) > tolerance;

function adjacent([l,t,r,b],[x,y,u,v]) {
  return ((close(b,y)||close(t,v))&&overlap(l,r,x,u)) ||
    ((close(r,x)||close(l,u))&&overlap(t,b,y,v)) ||
    (overlap(l,r,x,u)&&overlap(t,b,y,v));
}

function bandRegions(regions,strokes,table,position) {
  const [left,top,right,bottom]=table;
  const upper=position==='header';
  const contact=upper?top:bottom;
  const nearEdge=upper?3:1;
  const farEdge=upper?1:3;
  const hits=regions.filter(({sourceType,bboxPt:[l,t,r,b]})=>sourceType==='pdf_native'&&
    l>=left-tolerance&&r<=right+tolerance&&
    (upper?b<=contact+tolerance:t>=contact-tolerance));
  const selected=new Set(hits.filter(({bboxPt})=>close(bboxPt[nearEdge],contact)));
  const contactRegions=[...selected];
  // A physical rule and the adjoining cells must span the table footprint.
  const covered=contactRegions.map(({bboxPt:[l,,r]})=>[l,r]).sort((a,b)=>a[0]-b[0]);
  let edge=left;
  for(const [l,r] of covered){
    if(l>edge+tolerance)break;
    edge=Math.max(edge,r);
  }
  const hasRule=at=>strokes.some(({bboxPt:[l,t,r,b],sourceType,style})=>sourceType==='pdf_native'&&
    style?.basis==='exact'&&style.pattern==='solid'&&close(t,at)&&close(b,at)&&
    l<=left+tolerance&&r>=right-tolerance);
  if(edge<right-tolerance||!hasRule(contact))return [];
  for(const region of selected){
    for(const other of hits){
      if(!selected.has(other)&&adjacent(region.bboxPt,other.bboxPt))selected.add(other);
    }
  }
  if(selected.size<2)return [];
  const bounds=[...selected].map(({bboxPt})=>bboxPt[farEdge]);
  const outer=upper?Math.min(...bounds):Math.max(...bounds);
  if(!hasRule(outer))return [];
  return hits.filter(region=>selected.has(region)).map(region=>region.id);
}

/** A structured form must also have a measured upper grid joined to the table. */
export function evaluateFormBands({formType,regions,strokes,tableBoxPt}) {
  const sourceRegions=[...regions];
  const headerRegionIds=formType==='structured_form'?bandRegions(sourceRegions,strokes,tableBoxPt,'header'):[];
  if(!headerRegionIds.length)return {kind:'flowing',headerRegionIds,footerRegionIds:[]};
  return {kind:'fixed_form',headerRegionIds,footerRegionIds:bandRegions(sourceRegions,strokes,tableBoxPt,'footer')};
}
