import {createPdfEngine} from '@flowdoc/core';
import {rendererIdentity,snapshotResources} from './dist/fonts/snapshot.js';
import sharp from 'sharp';
import {tmpdir} from 'node:os';

// Executed from the Service root, locally or in its configured Linux container.
let input='';
process.stdin.setEncoding('utf8');
for await(const chunk of process.stdin) input+=chunk;
const {document,images,snapshot}=JSON.parse(input);
if(snapshot.rendererIdentity.sha256!==rendererIdentity.sha256)throw Error("Core package mismatch");
const resources=await snapshotResources(snapshot,tmpdir());
const engine=await createPdfEngine(resources);
if(!engine.ok)throw Error('Font runtime unavailable');
const decoded=Object.create(null);
for(const [id,base64] of Object.entries(images)){
  const {data,info}=await sharp(Buffer.from(base64,'base64'),{limitInputPixels:8_000_000})
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const count=info.width*info.height, bytes=new Uint8Array(count*3),alpha=new Uint8Array(count);
  for(let i=0;i<count;i++){
    bytes.set(data.subarray(i*4,i*4+3),i*3);
    alpha[i]=data[i*4+3];
  }
  decoded[id]={kind:'rgb',width:info.width,height:info.height,bytes,alpha};
}
async function render(){
  const result=await engine.value.generatePdf(document,decoded);
  if(!result.ok)throw Error('Could not render document');
  return Buffer.from(result.value.bytes).toString('base64');
}
const plain=await render();
const sections=new Map(document.sections.map(s=>[s.sectionId,s.definitionId]));
const colors={};
const usedColors=new Set(Array.from(JSON.stringify(document).matchAll(/"([a-f0-9]{6})"/gi),m=>parseInt(m[1],16)));
let color=0x204060;
function mark(scope,band){
  for(const table of Object.values(scope.nodes)){
    if(table.type!=='table')continue;
    const source=scope.sourceMap[table.id];
    const ref={sectionId:sections.get(source.sectionId),...(band?{band}:{}),
      ...(source.areaFormatId?{formatId:source.areaFormatId}:{}),nodeId:source.sourceId};
    while(usedColors.has(color))color++;
    const paint=color++;
    colors[paint]={ref,name:source.sourceId};
    for(const row of table.rowIds)for(const cell of scope.nodes[row].cellIds){
      scope.nodes[cell].props.fillColor=paint.toString(16).padStart(6,'0').toUpperCase();
    }
  }
}
mark(document);
for(const section of document.sections)for(const band of ['header','footer']){
  if(section[band])mark(section[band],band);
}
const bounds=Object.keys(colors).length?await render():plain;
process.stdout.write(JSON.stringify({plain,bounds,colors}));
