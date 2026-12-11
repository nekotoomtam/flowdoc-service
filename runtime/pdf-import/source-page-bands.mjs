const tolerancePt = 2;
const native = item => item.sourceType === 'pdf_native';
const supportedBodyEnds = new Set(['bounded_by_region','observed_rule']);
const allPages = 'repeat_on_continuation';
const firstPage = 'first_page_only';
const lastPage = 'last_page_only';
const review = 'review';

function pageCounter(page) {
  const words = new Map(page.text.filter(native).map(word=>[word.id,word.text]));
  const matches = (page.spacing?.lineMetrics??[]).flatMap(line => {
    if (line.sourceType!=='pdf_native'|| !line.textIds?.every(key=>words.has(key))) return [];
    const match = /^page\s+(\d{1,3})\s*(?:of|\/)\s*(\d{1,3})$/i.exec(line.textIds.map(key=>words.get(key)).join(' ').trim());
    if (!match || !Array.isArray(line.bboxPt)) return [];
    const [current,total] = match.slice(1).map(Number);
    return current>0&&current<=total?[{current,total,box:line.bboxPt,textIds:line.textIds}]:[];
  });
  return matches.length===1?matches[0]:null;
}

function sameGeometry(a,b) {
  return a.length===b.length&&a.every((value,index)=>typeof value==='string'?value===b[index]:
    Math.abs(value-b[index])<=tolerancePt);
}

function stableFields(page, table) {
  // Confirm conflicts only for labels whose value looks like a document key.
  // The key itself stays local. Geometry and page counters do not depend on a vendor name.
  const words = new Map(page.text.filter(native).map(word=>[word.id,word]));
  const fields = new Map();
  for (const pair of page.relationships??[]) {
    if (pair.kind!=='label_value_candidate' || !pair.labelTextIds?.length || !pair.toIds?.length) continue;
    const all = [...pair.labelTextIds,...pair.toIds].map(key=>words.get(key));
    if (all.some(word=>!word||word.bboxPt[3]>table.bboxPt[1])) continue;
    const label = all.slice(0,pair.labelTextIds.length).map(word=>word.text).join(' ').toLowerCase();
    const value = all.slice(pair.labelTextIds.length).map(word=>word.text).join('');
    if (/^(?=.{7,35}$)(?=.*[a-z])(?=.*\d)[a-z0-9-]+$/i.test(value)) fields.set(label,value);
  }
  return fields;
}

function bands(page,counter) {
  const [table,...other] = page.editableTables??[];
  if (!table||other.length) return {header:null,heading:null,footer:null,fields:new Map()};
  const headerVisible=Number.isFinite(page.spacing?.pageInsets?.content?.insetsPt?.top);
  const footerVisible=Number.isFinite(page.spacing?.pageInsets?.content?.insetsPt?.bottom);
  const top=table.bboxPt[1];
  const bottom=supportedBodyEnds.has(table.bodyEnd?.status)?table.bodyEnd.yPt:null;
  const knowsFooter=footerVisible&&Number.isFinite(bottom);
  const counterIds = new Set(counter.textIds);
  const items=[...page.text.filter(word=>native(word)&&!counterIds.has(word.id)),
    ...(page.images??[]).filter(image=>native(image)&&image.layer!=='background')];
  const footerItems=knowsFooter?items.filter(item=>item.bboxPt[1]>=bottom-.35):[];
  // A blank outer border by itself does not prove that footer content appears on the page.
  const footerRules=footerItems.length?(page.lines??[]).filter(rule=>native(rule)&&rule.bboxPt[1]>bottom+.35):[];
  const pack = items => items.map(item=>item.bboxPt.slice(0,2)).sort((a,b)=>a[1]-b[1]||a[0]-b[0]).flat();
  return {
    header:headerVisible?pack(items.filter(item=>item.bboxPt[3]<=top+.35)):null,
    heading:table.columns?.flatMap(column=>[column.leftPt,column.rightPt,(column.heading??'').trim().toLowerCase()])??null,
    footer:knowsFooter?pack([...footerItems,...footerRules]):null,
    fields:stableFields(page,table),
  };
}

function measuredPolicy(values, singlePosition) {
  if(values.some(value=>value===null))return review;
  const present=values.flatMap((value,index)=>value.length?[index]:[]);
  if(!present.length)return 'none';
  if(present.length===values.length&&values.every(value=>sameGeometry(value,values[0])))return allPages;
  if(present.length===1&&present[0]===(singlePosition===firstPage?0:values.length-1))return singlePosition;
  return review;
}

export function observeSourcePageBands(pages) {
  const counters=pages.map(pageCounter);
  const groups=[];
  const byPage=new Map();
  for(const [index,page] of pages.entries()) {
    const counter=counters[index];
    if(pages.length===1||counter?.total===1)byPage.set(page.pageNumber,{basis:'provisional'});
    else byPage.set(page.pageNumber,{basis:'review'});
  }
  for(const [index,page] of pages.entries()) {
    const first=counters[index];
    if(first?.current!==1||first.total<2||index+first.total>pages.length)continue;
    const chain=pages.slice(index,index+first.total);
    if(!chain.every((item,offset)=>{
      const seen=counters[index+offset];
      return item.pageNumber===page.pageNumber+offset&&seen?.current===offset+1&&seen.total===first.total&&
        sameGeometry(item.pageSizePt,page.pageSizePt)&&sameGeometry(seen.box.slice(0,2),first.box.slice(0,2));
    }))continue;
    const observations=chain.map((item,offset)=>bands(item,counters[index+offset]));
    const fields=new Map();
    if(observations.some(({fields:values})=>[...values].some(([label,value])=>{
      if(fields.has(label)&&fields.get(label)!==value)return true;
      fields.set(label,value);
      return false;
    })))continue;
    const record={basis:'observed',pages:chain.map(item=>item.pageNumber),
      pageHeader:measuredPolicy(observations.map(item=>item.header),firstPage),
      tableHeader:measuredPolicy(observations.map(item=>item.heading),firstPage),
      pageFooter:measuredPolicy(observations.map(item=>item.footer),lastPage)};
    groups.push(record);
    for(const [offset,item] of chain.entries())byPage.set(item.pageNumber,{...record,first:offset===0,last:offset===chain.length-1});
  }
  return {groups,byPage};
}
