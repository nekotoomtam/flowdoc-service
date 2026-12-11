import assert from 'node:assert/strict';
import {test} from 'vitest';
import {observeSourcePageBands} from '../runtime/pdf-import/source-page-bands.mjs';

function sheet(pageNumber,current,total,{footer=false,cropped=false,reference='QUOTEX001'}={}) {
  const word=(id,text,x,y)=>({id,text,sourceType:'pdf_native',bboxPt:[x,y,x+36,y+8]});
  const counter=word('counter',`Page ${current} of ${total}`,477,30);
  const text=[counter,word('title','Delivery',20,22),word('label','Reference',40,40),word('key',reference,82,40),
    word('heading','Goods',20,120),word('cargo','Packing',20,150)];
  if(footer)text.push(word('footer','Signature',30,688));
  return {pageNumber,pageSizePt:[612,792],text,images:[],
    relationships:[{kind:'label_value_candidate',labelTextIds:['label'],toIds:['key']}],
    spacing:{lineMetrics:[{textIds:[counter.id],sourceType:counter.sourceType,bboxPt:counter.bboxPt}],
      pageInsets:{content:{insetsPt:{top:15,bottom:cropped?null:35}}}},
    editableTables:[{bboxPt:[20,110,580,650],columns:[{leftPt:20,rightPt:580}],bodyEnd:{status:'observed_rule',yPt:650}}]};
}

test('observed continuation overrides the single sheet assumption independently for all three bands',()=>{
  const {byPage,groups}=observeSourcePageBands([sheet(1,1,2),sheet(2,2,2,{footer:true})]);
  assert.deepEqual(groups,[{basis:'observed',pages:[1,2],pageHeader:'repeat_on_continuation',
    tableHeader:'repeat_on_continuation',pageFooter:'last_page_only'}]);
  assert.equal(byPage.get(1).last,false);
  assert.equal(byPage.get(2).last,true);
  assert.equal(observeSourcePageBands([sheet(1,1,2)]).byPage.get(1).basis,'provisional');
});

test('separate forms, incomplete ranges and conflicting references do not establish a continuation',()=>{
  const singles=observeSourcePageBands([sheet(1,1,1),sheet(2,1,1)]);
  assert.equal(singles.groups.length,0);
  assert.deepEqual([...singles.byPage.values()], [{basis:'provisional'},{basis:'provisional'}]);
  assert.equal(observeSourcePageBands([sheet(1,1,3),sheet(3,3,3,{footer:true})]).groups.length,0);
  assert.equal(observeSourcePageBands([sheet(1,1,2),sheet(2,2,2,{reference:'QUOTEX002'})]).groups.length,0);
});

test('unknown bottom visibility cannot establish that the footer is absent',()=>{
  const {groups}=observeSourcePageBands([sheet(1,1,2,{cropped:true}),sheet(2,2,2,{footer:true})]);
  assert.equal(groups[0].pageFooter,'review');
});
