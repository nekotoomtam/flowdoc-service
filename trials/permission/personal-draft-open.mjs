import {promisify} from 'node:util';
import {gzip} from 'node:zlib';

const compress=promisify(gzip);

// Only plain rows are self-contained. Never return this as an editable draft.
export function openingWindow(draft,count,start=0){
  const def=draft?.definition,section=def?.sections?.[0],host=section?.source,fragment=host?.fragment;
  if(!Number.isInteger(count)||count<1||count>64||!draft?.fingerprint||!draft.revision||
    def?.schemaVersion!==2||def.nodeModelVersion!==20||!fragment||section.header||section.footer||
    host.repeats?.length||host.rowGroups?.length||host.cellRepeats?.length)return;
  const source=fragment.nodes,table=source[fragment.rootIds[0]];
  if(table?.type!=='table'||table.props?.headerRowCount||table.props?.repeatHeaderRows||
    table.rowIds.length<Math.max(count+1,96)||!Number.isSafeInteger(start)||start<0||
    start+count>table.rowIds.length)return;
  const nodes=Object.create(null),styles=Object.create(null);
  const schema=()=>({type:'object',fields:Object.create(null)});
  const inputSchema=schema(),globalSchema=schema();
  const rowIds=table.rowIds.slice(start,start+count);
  nodes[table.id]={...table,rowIds};
  for(const id of rowIds){
    const row=source[id];
    if(row?.type!=='table-row'||row.cellIds.length!==table.columns.length)return;
    nodes[id]=row;
    for(const key of row.cellIds){
      const cell=source[key];
      if(cell?.type!=='table-cell'||(cell.props?.rowSpan??1)!==1||(cell.props?.colSpan??1)!==1)return;
      nodes[key]=cell;
      for(const child of cell.childIds){
        const text=source[child];
        if(text?.type!=='text-block')return;
        for(const part of text.children){
          if(part.type==='text')continue;
          if(part.type!=='field-ref'||!['section','global'].includes(part.scope))return;
          const local=part.scope==='section';
          const fields=(local?section.inputSchema:def.globalSchema)?.fields;
          if(!fields||!Object.hasOwn(fields,part.key)||fields[part.key].type!=='string')return;
          (local?inputSchema:globalSchema).fields[part.key]=fields[part.key];
        }
        nodes[child]=text;
        for(const style of [text.props?.textStyleId,...text.children.map(part=>part.textStyleId)]){
          if(style&&Object.hasOwn(def.styles,style))styles[style]=def.styles[style];
        }
      }
    }
  }
  const {name,templateId,revision,fingerprint}=draft;
  const first={...section,inputSchema,source:{kind:host.kind,fragment:{rootIds:[table.id],nodes}}};
  const definition={name,templateId,version:def.version,schemaVersion:2,nodeModelVersion:20,
    book:def.book,pageLayouts:def.pageLayouts,styles,globalSchema,sections:[first],examples:[]};
  return {rows:count,total:table.rowIds.length,draft:{name,templateId,revision,fingerprint,definition,readOnly:true}};
}

// Two independently authorized reads. The browser checks revision and
// fingerprint before restoring selection.
export async function readPersonalDraft(service,id,headers,trial){
  const mode=headers['x-flowdoc-draft-open'];
  if(trial&&mode==='complete-preview'&&process.env.FLOWDOC_PERSONAL_ROW_TREE==='1'){
    const {readForPreview}=await import('./company-preview.mjs');
    return readForPreview(service,id,trial);
  }
  const match=typeof mode==='string'&&/^rows=([1-9]\d?)$/.exec(mode);
  const acceptsGzip=/(?:^|,)\s*gzip\s*(?:,|$)/i.test(headers['accept-encoding']??'');
  if(trial&&typeof mode==='string'&&mode.startsWith('preview-rows=')){
    const args=/^preview-rows=([1-9]\d*),(rows-v1:[a-f0-9]{64})$/.exec(mode);
    const unavailable={ok:true,previewRows:null};
    if(!args||!Number.isSafeInteger(Number(args[1])))return unavailable;
    const {readPreviewPrefix}=await import('./personal-row-trial.mjs');
    try{
      const previewRows=await readPreviewPrefix(trial.pool,trial.principal,id,Number(args[1]),args[2],
        headers['x-flowdoc-preview-prefix']==='64');
      if(!previewRows)return unavailable;
      const response={ok:true,previewRows};
      const bytes=Buffer.from(JSON.stringify(response));
      if(bytes.length>512*1024)return unavailable;
      return acceptsGzip?{ok:true,serialized:await compress(bytes,{level:1}),gzip:true}:response;
    }catch{
      // The ordinary full read repeats authorization and reports stale data.
      return unavailable;
    }
  }
  if(trial&&typeof mode==='string'&&mode.startsWith('slice=')){
    const args=/^slice=(0|[1-9]\d{0,8}),([1-9]\d?)(?:,([1-9]\d*),((?:rows-v1:)?[a-f0-9]{64}))?$/.exec(mode);
    const stale={ok:false,issues:[{code:'STALE_CURRENT',path:'draft'}]};
    if(!args||Number(args[2])>64||(!args[3]&&args[1]!=='0'))return stale;
    const {readRowTrial}=await import('./personal-row-trial.mjs');
    const slice=await readRowTrial(trial.pool,trial.principal,id,Number(args[1]),Number(args[2]),
      Number(args[3]),args[4],!args[3]&&headers['x-flowdoc-shared-text']==='1');
    if(slice){
      const response={ok:true,slice,...(slice.draft.fingerprint.startsWith('rows-v1:')?{previewRowsEnabled:true}:{})};
      if(response.previewRowsEnabled&&process.env.FLOWDOC_PERSONAL_LAYOUT_SLICES==='1'&&process.env.FLOWDOC_PERSONAL_VIEWPORT==='1')
        response.previewViewEnabled=true;
      const bytes=Buffer.from(JSON.stringify(response));
      if(bytes.length<=256*1024)return acceptsGzip?
        {ok:true,serialized:await compress(bytes,{level:1}),gzip:true}:response;
    }
    if(args[3])return stale;
    return service.getEditorResponse(id);
  }
  if(match&&Number(match[1])<=64){
    const result=await service.get(id);
    const opening=result.ok&&openingWindow(result.value,Number(match[1]));
    if(!opening)return result;
    const head={ok:true,opening};
    const line=Buffer.from(JSON.stringify(head));
    if(line.length>256*1024)return result;
    return acceptsGzip?{ok:true,serialized:await compress(line,{level:1}),gzip:true}:head;
  }
  const result=await service.getEditorResponse(id);
  if(mode!=='complete'||!result.ok||!result.serialized||!acceptsGzip)return result;
  return {ok:true,serialized:await compress(result.serialized,{level:1}),gzip:true};
}
