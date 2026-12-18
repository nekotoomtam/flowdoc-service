import {promisify} from 'node:util';
import {gzip} from 'node:zlib';

const compress=promisify(gzip);

// Only plain rows are self-contained. Never return this as an editable draft.
export function openingWindow(draft,count){
  const def=draft?.definition,section=def?.sections?.[0],host=section?.source,fragment=host?.fragment;
  if(!Number.isInteger(count)||count<1||count>64||!draft?.fingerprint||!draft.revision||
    def?.schemaVersion!==2||def.nodeModelVersion!==20||!fragment||section.header||section.footer||
    host.repeats?.length||host.rowGroups?.length||host.cellRepeats?.length)return;
  const source=fragment.nodes,table=source[fragment.rootIds[0]];
  if(table?.type!=='table'||table.props?.headerRowCount||table.props?.repeatHeaderRows||
    table.rowIds.length<Math.max(count+1,96))return;
  const nodes=Object.create(null),styles=Object.create(null);
  const schema=()=>({type:'object',fields:Object.create(null)});
  const inputSchema=schema(),globalSchema=schema();
  const rowIds=table.rowIds.slice(0,count);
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
// fingerprint before restoring selection. Keep no snapshot between requests.
export async function readPersonalDraft(service,id,headers){
  const mode=headers['x-flowdoc-draft-open'];
  const match=typeof mode==='string'&&/^rows=([1-9]\d?)$/.exec(mode);
  const acceptsGzip=/(?:^|,)\s*gzip\s*(?:,|$)/i.test(headers['accept-encoding']??'');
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
