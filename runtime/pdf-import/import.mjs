import {readFile,writeFile} from 'node:fs/promises';

const rules = new URL('authoring-cases.txt', import.meta.url);
const guide = new URL('structure-and-data.txt', import.meta.url);
const contract = new URL('model20-contract.txt', import.meta.url);
const badText = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u;

function mergedPageCounterSupported(validateTemplate){
  // Two Core builds can share a package version. Probe the exact authored shape.
  const pt=value=>({value,unit:'pt'});
  const inputSchema={type:'object',fields:{}};
  const text=(id,children,props={})=>({id,type:'text-block',role:{role:'paragraph'},props:{textStyleId:'body',...props},children});
  const row=(id,cellIds)=>({id,type:'table-row',props:{allowBreak:false},cellIds});
  const cell=(id,columnIndex,childIds,span={})=>({id,type:'table-cell',props:{columnIndex,...span},childIds});
  const table={id:'table',type:'table',props:{headerRowCount:0,repeatHeaderRows:false},
    columns:[{width:pt(100)},{width:pt(100)}],rowIds:['first','second']};
  const counter=text('counter',[{id:'current',type:'system-page-field',field:'current',width:pt(12)}],{pageFieldLayout:'compact'});
  return validateTemplate({
    schemaVersion:1,nodeModelVersion:20,version:1,
    templateId:'01000000-0000-4000-8000-000000000001',docKey:'import-capability',name:'Import capability',
    book:{contentSlot:'body',defaultPageLayoutId:'normal'},
    pageLayouts:{normal:{page:{size:'A4',orientation:'portrait',margin:{top:pt(36),right:pt(36),bottom:pt(36),left:pt(36)}}}},
    styles:{body:{fontFamilyKey:'sarabun',fontWeight:'normal',fontSize:pt(10),lineHeightPt:12}},globalSchema:inputSchema,examples:[],
    sections:[{id:'01000000-0000-4000-8000-000000000002',sectionKey:'form',label:'Form',nameBase:'Form',inputSchema,
      numbering:{mode:'restart',startAt:1},
      source:{kind:'authored',repeats:[],fragment:{rootIds:['body'],nodes:{body:text('body',[{id:'literal',type:'text',text:'Body'}])}}},
      header:{baseTextStyleId:'body',inputSchema,fragment:{rootIds:['table'],nodes:{
        table,first:row('first',['leftFirst','merged']),second:row('second',['leftSecond']),
        leftFirst:cell('leftFirst',0,[]),leftSecond:cell('leftSecond',0,[]),merged:cell('merged',1,['counter'],{rowSpan:2}),counter,
      }}},
    }],
  }).ok;
}

function pageCounterInstructions(validateTemplate){
  const capability='Page counter capability of the installed Core: ';
  const fields='Only in a supported position, use a text-block with props.pageFieldLayout:"compact" and ordered inline text and {id,type:"system-page-field",field:"current"|"total"|"sectionTotal",width:{value:n,unit:"pt"}} children. The compact block must fit one line after substituting digits. Keep the literal label and punctuation around field runs, and reserve enough digit width. Page counter values come from Core after pagination. Omit native counter values from inputSchema and sampleRequest.';
  const placement=mergedPageCounterSupported(validateTemplate)
    ? 'Use compact counters in band root text blocks and direct text-block children of band table cells, including a merged cell. Keep the counter in the observed cell with its measured left/top inset or alignment. For a vertical merge use rowSpan on the origin and omit covered cells in later rows. In a band grid use headerRowCount:0 for that merge. Never move the counter to the band edge or a root paragraph merely to encode it.'
    : 'Use compact counters only in band root text blocks. Never put a system-page-field or compact pageFieldLayout in a band table cell or frame, including merged cells. For a counter inside a cell keep the position as editable source text and report the native counter limitation. Use a regular bound string when the observed counter text differs by occurrence. Do not move it outside its cell.';
  return capability+placement+' '+fields;
}

export function buildRequest(model,identity,pdf,evidence,instructions){
  const content=[{type:'input_text',text:'Return JSON. '+JSON.stringify({identity,sourceMeasurements:evidence})}];
  if(pdf!==undefined)content.push({
    type:'input_file',filename:'selected-pages.pdf',file_data:'data:application/pdf;base64,'+pdf.toString('base64'),detail:'high',
  });
  return {
    model, store:false, max_output_tokens:19000,
    instructions,
    input:[{role:'user',content}],
    text:{format:{type:'json_object'}},
  };
}

function inspectStrings(value){
  if(typeof value==='string'&&(!value.isWellFormed()||badText.test(value)))throw new Error('Model output contains invalid Unicode or a prohibited control character');
  if(value&&typeof value==='object'){
    for(const [key,item] of Object.entries(value)){
      inspectStrings(key);
      inspectStrings(item);
    }
  }
}

export function importResult(raw,identity){
  const {definition,sampleRequest,assetBindings,limitations}=raw??{};
  if(definition?.nodeModelVersion!==20||definition.templateId!==identity.templateId||
     definition.docKey!==identity.docKey||sampleRequest?.docKey!==identity.docKey){
    throw new Error('Model output does not match the reserved Model 20 identity');
  }
  if(!assetBindings||typeof assetBindings!=='object'||Array.isArray(assetBindings)||
     Object.entries(assetBindings).some(([key,marker])=>!Object.hasOwn(identity.assets,key)||marker!==identity.assets[key])){
    throw new Error('Model output references an unexpected import asset');
  }
  // Preserve categorized model notes in the string list consumed by Service.
  const notes=limitations&&typeof limitations==='object'&&!Array.isArray(limitations)
    ? Object.entries(limitations).map(([topic,note])=>topic+': '+(typeof note==='string'?note:JSON.stringify(note)))
    : limitations;
  if(!Array.isArray(notes)||notes.some(item=>typeof item!=='string'))throw new Error('Model output is missing its limitations');
  inspectStrings(raw);
  return notes===limitations?raw:{...raw,limitations:notes};
}

export function openAiResult(answer,identity){
  if(answer?.status!=='completed')throw new Error('OpenAI response was incomplete or unsuccessful');
  const parts=answer.output?.flatMap(item=>item.content??[])??[];
  if(parts.some(item=>item.type==='refusal'))throw new Error('OpenAI declined to generate the import draft');
  const text=parts.filter(item=>item.type==='output_text').map(item=>item.text).join('\n');
  let raw;
  try{raw=JSON.parse(text);}
  catch{throw new Error('OpenAI did not return a readable JSON draft');}
  return importResult(raw,identity);
}

function checkedCoreValue(result,stage){
  if(!result.ok)throw new Error('Generated draft failed Core '+stage+': '+result.issues.map(({code,path})=>code+' '+path).join(', '));
  return result.value;
}

export async function generateDraft({pdf,evidence,identity,model,key,receiptPath,fontReleases}){
  const instructions=(await Promise.all([contract,rules,guide].map(path=>readFile(path,'utf8')))).join('\n\n');
  let fontProfile="Host font profile: schemaVersion 1. Use fontFamilyKey:'sarabun', fontWeight:'normal' or 'bold'.";
  if(fontReleases!==undefined){
    if(!Array.isArray(fontReleases)||!fontReleases.length)throw new Error('Expected at least one available font release');
    const releases=fontReleases.map(({familyName,releaseId,faces})=>{
      if(typeof familyName!=='string'||!familyName.trim()||!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(releaseId)||!Array.isArray(faces)||!faces.length)throw new Error('Invalid font release');
      return {familyName,releaseId,faces:faces.map(({weight,style})=>{
        if(!Number.isInteger(weight)||weight<1||weight>1000||!['normal','italic'].includes(style))throw new Error('Invalid font face');
        return {weight,style};
      })};
    });
    fontProfile='Host font profile: schemaVersion 2. Use font:{kind:"library",releaseId,weight,style} in every named text style. Match source family and face to this available catalog: '+JSON.stringify(releases);
  }
  const {validateTemplate,prepareGeneration,composeDocument}=await import('@flowdoc/core');
  const counterProfile=pageCounterInstructions(validateTemplate);
  const request=buildRequest(model,identity,pdf,evidence,instructions+'\n\n'+counterProfile+'\n\n'+fontProfile);
  const response=await fetch('https://api.openai.com/v1/responses',{
    method:'POST',redirect:'error',
    headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify(request),
    signal:AbortSignal.timeout(300_000),
  });
  if(!response.ok)throw new Error('OpenAI request failed with HTTP '+response.status);
  const answer=await response.json();
  await writeFile(receiptPath,JSON.stringify({status:answer.status,model:answer.model,usage:answer.usage,requestId:response.headers.get('x-request-id')},null,2)+'\n');
  const draft=openAiResult(answer,identity);
  const template=checkedCoreValue(validateTemplate(draft.definition),'definition');
  const input=checkedCoreValue(prepareGeneration(template,draft.sampleRequest),'sample data');
  checkedCoreValue(composeDocument(template,input),'composition');
  return draft;
}

export async function submitDraft({url,token,result,manifest,readAsset}){
  async function call(route,method='GET',body){
    const binary=Buffer.isBuffer(body);
    const response=await fetch(new URL(route,url),{
      method,redirect:'error',
      headers:{Authorization:'Bearer '+token,...(body!==undefined?{'Content-Type':binary?'image/png':'application/json'}:{})},
      ...(body!==undefined?{body:binary?body:JSON.stringify(body)}:{}),
      signal:AbortSignal.timeout(60_000),
    });
    const envelope=await response.json();
    if(!response.ok||!envelope.ok){
      const issues=Array.isArray(envelope.issues)?envelope.issues.map(issue=>({code:issue.code,path:issue.path})):[];
      throw new Error(method+' '+route+' failed (HTTP '+response.status+'): '+JSON.stringify(issues));
    }
    return envelope.value;
  }

  const {definition,sampleRequest}=result;
  const docKey=definition.docKey;
  const candidate=await call('/authoring/validate','POST',{definition,sampleRequest});
  if(!candidate.composed)throw new Error('FlowDoc did not compose the sample');
  const {templateId}=await call('/authoring/drafts','POST',{docKey,name:definition.name,idempotencyKey:docKey+'-create'});
  const draft=await call('/authoring/drafts/'+templateId);
  if(draft.revision>1)throw new Error('Draft was edited after PDF import');
  const storedDefinition={...definition,templateId};
  const saved=await call('/authoring/drafts/'+templateId,'PUT',{
    expectedRevision:0,definition:storedDefinition,idempotencyKey:docKey+'-save',
  });
  if((draft.revision!==0&&draft.revision!==saved.revision)||saved.revision!==1)throw new Error('Draft revision changed during PDF import');

  const sample=JSON.stringify(sampleRequest);
  const used=manifest.assets.filter(asset=>sample.includes(JSON.stringify(asset.marker)));
  let previewInput=sampleRequest;
  if(used.length){
    const items=await Promise.all(used.map(async asset=>({...asset,bytes:await readAsset(asset)})));
    const upload=await call('/authoring/uploads','POST',{
      requestKey:docKey+'-assets',
      items:items.map(({key,bytes})=>({key,source:'upload',mediaType:'image/png',byteSize:bytes.length})),
    });
    const replacements=new Map();
    for(const asset of items){
      const resource=upload.items.find(item=>item.key===asset.key);
      if(!resource)throw new Error('FlowDoc did not reserve the requested asset');
      if(upload.status!=='ready')await call('/authoring/uploads/'+upload.uploadId+'/items/'+resource.resourceId+'/content','PUT',asset.bytes);
      replacements.set(asset.marker,resource.resourceId);
    }
    const finalized=await call('/authoring/uploads/'+upload.uploadId+'/finalize','POST');
    if(finalized.status!=='ready')throw new Error('FlowDoc did not finalize import assets');
    previewInput=JSON.parse(sample,(_,value)=>replacements.get(value)??value);
    previewInput.uploadId=upload.uploadId;
  }
  const preview=await call('/authoring/drafts/'+templateId+'/previews','POST',{
    expectedRevision:saved.revision,sampleRequest:previewInput,idempotencyKey:docKey+'-preview',
  });
  return {templateId,revision:saved.revision,jobId:preview.jobId,limitations:result.limitations};
}
