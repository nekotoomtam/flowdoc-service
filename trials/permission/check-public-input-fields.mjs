import assert from 'node:assert/strict';
import {test} from 'node:test';
import {publicInputFields} from '../../dist/templates/public-input-fields.js';

test('public fields retain nested input shapes without exporting values or computed fields',()=>{
  const secret='private fixture';
  const schema=fields=>({type:'object',fields});
  const text={type:'string',default:secret,description:secret};
  const privateFields={words:{type:'string',computed:{calculation:secret}},total:{type:'number',formula:{source:secret}}};
  const nested=schema({name:text,...privateFields});
  const result=publicInputFields({
    examples:[secret],globalSchema:schema({rows:{type:'array',items:nested},...privateFields}),
    sections:[{sectionKey:'body',inputSchema:schema({lines:{type:'area',areaId:'internal'}}),
      header:{inputSchema:nested},footer:{inputSchema:nested}}],
    areaFormats:{internalId:{ownerAreaId:'internal',key:'line',inputSchema:nested,layout:secret}}
  });
  const fields=[{key:'name',type:'string',required:false}];
  assert.deepEqual(result,{data:[{key:'rows',type:'array',required:false,items:fields}],
    sections:[{sectionKey:'body',header:fields,footer:fields,
      data:[{key:'lines',type:'area',required:false,formats:[{format:'line',data:fields}]}]}]});
});
