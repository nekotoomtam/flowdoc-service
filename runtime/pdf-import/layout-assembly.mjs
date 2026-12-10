import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {planFromEvidence} from './layout-plan.mjs';
import {composePlannedPage} from './layout-compose.mjs';
import {packLayoutDrafts} from './layout-pack.mjs';
import {interpretPaginationResponse,readPreparedPagination,stagePaginationRequest} from './pagination-evidence.mjs';

async function json(path){return JSON.parse(await readFile(path,'utf8'));}

function checkDecision(context,result){
  const key=item=>JSON.stringify([item.pageNumber,item.sourceId,item.type,item.kind??null]);
  const aliases=new Map([...context.references].map(([alias,item])=>[key(item),alias]));
  const resolve=items=>items.map(item=>{
    const alias=aliases.get(key(item));
    if(!alias)throw new Error('Decision cites evidence outside this preparation');
    return alias;
  });
  const decisions=Object.fromEntries(Object.entries(result.decisions).map(([section,value])=>[section,
    {policy:value.policy,basis:value.basis,reason:value.reason,targetIds:resolve(value.targets),evidenceIds:resolve(value.evidence)}]));
  const unknowns=result.unknowns.map(item=>({reason:item.reason,evidenceIds:resolve(item.evidence)}));
  return interpretPaginationResponse(context,{formType:result.formType,paginationEvidence:result.paginationEvidence,...decisions,unknowns});
}

function decisionForPage(decision,pageNumber,sourceBands) {
  return {...decision,selectedPages:[pageNumber],sourceBands,
    ...(sourceBands&&sourceBands.basis!=='observed'?{paginationEvidence:'not_observed'}:{}),
    decisions:Object.fromEntries(Object.entries(decision.decisions).map(([role,item])=>[role,{
      ...item,targets:item.targets.filter(ref=>ref.pageNumber===pageNumber),
      evidence:item.evidence.filter(ref=>ref.pageNumber===pageNumber),
    }]))};
}

export async function assembleLayoutDraft({dir,out,decisionPath=join(dir,'pagination-decision.json'),decision:receipt,embedTableAnchor}){
  const {evidence,sourcePageCount}=await readPreparedPagination(dir);
  const result=receipt??await json(decisionPath);
  const model=result.model??(await json(join(dir,'pagination-request.json'))).model;
  if(result.sourceDocumentId!==undefined && result.sourceDocumentId!==evidence.documentId){
    throw new Error('Pagination decision does not match this preparation');
  }
  const current=stagePaginationRequest(evidence,{model,sourcePageCount});
  const matches=ctx=>ctx.status==='staged' && ctx.requestBytes===result.requestBytes &&
    createHash('sha256').update(JSON.stringify(ctx.request)).digest('hex')===result.requestSha256;
  // Decisions already saved must still match the exact request that produced them.
  const spacing=matches(current)?current:stagePaginationRequest(evidence,{model,sourcePageCount,bandEvidence:false});
  const context=matches(spacing)?spacing:stagePaginationRequest(evidence,{model,sourcePageCount,legacy:true});
  if(!matches(context)){
    if(current.status==='review')return current;
    throw new Error('Pagination decision does not match this preparation');
  }
  const requestSha256=result.requestSha256;
  const decision=checkDecision(context,result);
  const core=await import('@flowdoc/core');
  const candidates=[];
  for(const page of evidence.pages){
    const sourceBands=context.bandObservation?.byPage.get(page.pageNumber);
    const plan=planFromEvidence({...evidence,pages:[page]},decisionForPage(decision,page.pageNumber,sourceBands));
    const candidate=composePlannedPage(plan,core,{embedTableAnchor});
    if(candidate.status!=='preview')return {...candidate,pageNumbers:[page.pageNumber]};
    candidates.push(candidate);
  }
  const candidate=packLayoutDrafts(candidates,core);
  if(candidate.status!=='preview')return candidate;
  const {default:sharp}=await import('sharp');
  const staging=await mkdtemp(join(dirname(out),'.layout-draft-'));
  try{
    for(const asset of candidate.assetCopies){
      const input=await readFile(join(dir,asset.sourceFile));
      const scale=Math.min(4,2400/Math.max(asset.paintedWidthPt,asset.paintedHeightPt));
      const width=Math.max(1,Math.round(asset.paintedWidthPt*scale));
      const height=Math.max(1,Math.round(asset.paintedHeightPt*scale));
      await sharp(input).resize(width,height,{fit:'fill'}).png().toFile(join(staging,`${asset.key}.png`));
    }
    await writeFile(join(staging,'compile-report.json'),JSON.stringify({...candidate.proof,requestSha256,model,assetCopies:candidate.assetCopies},null,2)+'\n');
    await writeFile(join(staging,'draft.json'),JSON.stringify(candidate.draft,null,2)+'\n');
    await rename(staging,out);
  }catch(error){
    await rm(staging,{recursive:true,force:true});
    throw new Error('Unable to store the draft package', {cause:error});
  }
  return {status:'preview',sourcePages:evidence.pages.map(page=>page.pageNumber),templateId:candidate.draft.definition.templateId,
    sourceStrokeCount:candidates.reduce((sum,page)=>sum+page.proof.strokes.length,0)};
}
