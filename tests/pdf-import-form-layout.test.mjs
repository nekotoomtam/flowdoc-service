import assert from 'node:assert/strict';
import {test} from 'vitest';
import {evaluateFormBands} from '../runtime/pdf-import/layout-form.mjs';

const native = 'pdf_native';
const makeRegion = (id,bboxPt,sourceType=native) => ({id,bboxPt,sourceType});
const makeRule = (y,x1=20,x2=180) => ({bboxPt:[x1,y,x2,y],sourceType:native,style:{basis:'exact',pattern:'solid'}});
const source={
  formType:'structured_form',tableBoxPt:[20,60,180,180],
  regions:[
    makeRegion('upper-left',[20,15,90,60]),makeRegion('upper-right',[90,15,180,60]),
    makeRegion('body',[20,60,180,180]),
    makeRegion('lower-top',[20,180,180,200]),
    makeRegion('lower-left',[20,200,90,240]),makeRegion('lower-right',[90,200,180,240]),
    makeRegion('separate-note',[20,245,180,251]),
  ],
  strokes:[makeRule(15),makeRule(60),makeRule(180),makeRule(200),makeRule(240)],
};

test('connected native grids separate fixed page bands from the cargo table',()=>{
  const result=evaluateFormBands({...source,regions:source.regions.values()});
  assert.deepEqual(result,{kind:'fixed_form',headerRegionIds:['upper-left','upper-right'],
    footerRegionIds:['lower-top','lower-left','lower-right']});
});

test('a measured title above a cargo table cannot by itself make a fixed form',()=>{
  assert.deepEqual(evaluateFormBands({...source,regions:source.regions.filter(region=>region.id==='body')}),
    {kind:'flowing',headerRegionIds:[],footerRegionIds:[]});
  assert.equal(evaluateFormBands({...source,formType:'flow_document'}).kind,'flowing');
});

test('a confirmed header repeats independently of a loose or inferred ending',()=>{
  const regions=source.regions.map(region=>region.id.startsWith('lower')?{...region,sourceType:'image_ocr'}:region);
  const {kind,footerRegionIds}=evaluateFormBands({...source,regions});
  assert.equal(kind,'fixed_form');
  assert.deepEqual(footerRegionIds,[]);
});

test('translation and relabeling leave the structural classification unchanged',()=>{
  const shift=box=>box.map((value,index)=>value+(index%2===0?13:34));
  const moved=evaluateFormBands({...source,tableBoxPt:shift(source.tableBoxPt),
    regions:source.regions.map((region,index)=>({...region,id:'other-'+index,bboxPt:shift(region.bboxPt)})),
    strokes:source.strokes.map(stroke=>({...stroke,bboxPt:shift(stroke.bboxPt)}))});
  assert.deepEqual(moved,{kind:'fixed_form',headerRegionIds:['other-0','other-1'],footerRegionIds:['other-3','other-4','other-5']});
});
