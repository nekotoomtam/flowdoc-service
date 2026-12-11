import assert from 'node:assert/strict';
import {test} from 'vitest';
import {projectImportedLayout,projectMeasuredStrokes} from '../runtime/pdf-import/layout-strokes.mjs';

const makeStroke = (id,bboxPt,sourceType = 'pdf_native') => ({id,bboxPt,sourceType,
  style:{basis:'exact',pattern:'solid',widthPt:0.5,inkRgb:[0,0,0],dashPatternPt:null}});
const page = (options = {}) => ({widthPt:200,heightPt:250,lines:[],borders:[],...options});
const nativeTop = yPt => ({nodeId:'section-example~cargo',x1Pt:20,y1Pt:yPt,x2Pt:179.75,y2Pt:yPt,
  widthPt:0.5,color:'000000',style:'single'});
const proof = {pageSize:[200,250],tableBoxPt:[20,75,179.75,175],tableNodeId:'cargo',headingNodeId:'heading',
  anchors:{sourceEndPt:220,topHeadingTextPt:79},strokes:[
    makeStroke('upper',[20,10,179.75,10]),makeStroke('left',[20,10,20,225]),
    makeStroke('cargo-top',[19.75,75,180,75]),makeStroke('cargo-bottom',[20,175,179.75,175]),
    makeStroke('closing',[20,225,179.75,225]),makeStroke('guide',[80,75,80,175],'inferred'),
  ]};

test('a first-page preview uses exact source endpoints and excludes inferred lines', () => {
  const result = projectMeasuredStrokes(proof, [page()]);
  assert.deepEqual(result.strokeProof[0].strokes.map(stroke => [stroke.sourceId, stroke.bboxPt]),
    proof.strokes.filter(stroke => stroke.sourceType === 'pdf_native').map(stroke => [stroke.id, stroke.bboxPt]));
  assert.equal(result.pages[0].borders.length, 5);
  assert.deepEqual(result.warnings, [{code:'stroke-is-not-native-exact',sourceId:'guide'}]);
});

test('multipage borders retain upper and closing regions, cover overflow and strip the native anchor',() => {
  const original = [page({borders:[nativeTop(75.7)],lines:[{xPt:30,yPt:204,widthPt:20,heightPt:5}]}),
    page({borders:[nativeTop(17)],lines:[{xPt:30,yPt:205,widthPt:20,heightPt:6}]}),page({borders:[nativeTop(17)]})];
  const result = projectMeasuredStrokes(proof,original);
  assert.deepEqual(result.strokeProof.map(item => item.strokes.map(stroke => stroke.sourceId)),
    [['upper','left','cargo-top'],['left','cargo-top'],['left','cargo-top','cargo-bottom','closing']]);
  assert.deepEqual(result.strokeProof.map(item => item.strokes.find(stroke => stroke.sourceId === 'left').bboxPt),
    [[20,10,20,209],[20,17,20,211],[20,17,20,225]]);
  assert.deepEqual(result.strokeProof.map(item => item.tableTop.basis),
    ['source-table-box','native-table-border','native-table-border']);
  assert.deepEqual(result.strokeProof.map(item => item.tableBottomPt),[209,211,175]);
  assert.deepEqual(result.pages.map(item => item.borders.length),[3,2,4]);
  assert.ok(result.strokeProof.every(item => item.strokes.find(stroke => stroke.sourceId === 'cargo-top').replacedNativeTop));
  assert.deepEqual(result.warnings,[{code:'stroke-is-not-native-exact',sourceId:'guide'}]);
  assert.deepEqual(original.map(item => item.borders.length),[1,1,1]);
});

test('raw heading geometry can anchor a continuation and missing evidence does not invent paint',() => {
  const withoutGuide = {...proof,strokes:proof.strokes.filter(stroke => stroke.id !== 'guide')};
  const result = projectMeasuredStrokes(withoutGuide,[page(),page({commands:[{nodeId:'section-example~heading',bounds:{yPt:19}}]}),page()]);
  assert.deepEqual(result.strokeProof[1].tableTop,{yPt:15,basis:'observed-heading'});
  assert.deepEqual(result.strokeProof[2].strokes.map(stroke => stroke.sourceId),['cargo-bottom','closing']);
  assert.deepEqual(result.warnings,[{code:'continuation-table-top-unresolved',page:3}]);
});

test('import geometry stays on matching section instances and skips unrelated or blank pages', () => {
  const saved = {...proof,sectionDefinitionId:'imported'};
  const first = page({sectionId:'a',pageRole:'body',borders:[nativeTop(75)]});
  const next = page({sectionId:'a',pageRole:'body',borders:[nativeTop(17)]});
  const blank = page({sectionId:'a',pageRole:'blank'});
  const secondInstance = page({sectionId:'b',pageRole:'body'});
  const unrelated = {sectionId:'c',pageRole:'body',widthPt:400,heightPt:200,borders:[]};
  const sections=[{sectionId:'a',definitionId:'imported'},{sectionId:'b',definitionId:'imported'},
    {sectionId:'c',definitionId:'other'}];
  const {pages}=projectImportedLayout(saved,[first,next,blank,secondInstance,unrelated],sections);
  assert.deepEqual(pages.map(item=>item.borders.map(border=>border.nodeId)),[
    ['measured-stroke~upper','measured-stroke~left','measured-stroke~cargo-top'],
    ['measured-stroke~left','measured-stroke~cargo-top','measured-stroke~cargo-bottom','measured-stroke~closing'],
    [],
    ['measured-stroke~upper','measured-stroke~left','measured-stroke~cargo-top','measured-stroke~cargo-bottom','measured-stroke~closing'],
    [],
  ]);
  assert.equal(pages[2],blank);
  assert.equal(pages[4],unrelated);
});

test('a fixed form keeps the original upper grid, table frame and closing lines on every page', () => {
  const fixed = {...proof,form:{kind:'fixed_form',headerRegionIds:['upper'],footerRegionIds:['closing']}};
  const result = projectMeasuredStrokes(fixed,[page(),page(),page()]);
  for (const painted of result.strokeProof) {
    assert.equal(painted.tableTop.yPt,75);
    assert.equal(painted.tableBottomPt,175);
    assert.deepEqual(painted.strokes.map(stroke => [stroke.sourceId,stroke.bboxPt]),
      proof.strokes.filter(stroke => stroke.sourceType === 'pdf_native').map(stroke => [stroke.id,stroke.bboxPt]));
  }
});

test('observed last-page footer overrides the fixed grid without hiding a printed table edge',()=>{
  const measured={...proof,form:{kind:'fixed_form',footerRegionIds:['closing'],bandVisibility:{upper:'all',closing:'last'}}};
  const {strokeProof}=projectMeasuredStrokes(measured,[page(),page()]);
  assert.ok(strokeProof.every(part=>part.strokes.some(stroke=>stroke.sourceId==='upper')));
  assert.ok(strokeProof.every(part=>part.strokes.some(stroke=>stroke.sourceId==='cargo-bottom')));
  assert.deepEqual(strokeProof.map(part=>part.strokes.some(stroke=>stroke.sourceId==='closing')),[false,true]);
  const preceding={...measured,form:{...measured.form,bandVisibility:{upper:'all',closing:'none'}}};
  const [onePage]=projectMeasuredStrokes(preceding,[page()]).strokeProof;
  assert.ok(!onePage.strokes.some(stroke=>stroke.sourceId==='closing'));
  assert.deepEqual(onePage.strokes.find(stroke=>stroke.sourceId==='left').bboxPt,[20,10,20,175]);
  const [overflow]=projectMeasuredStrokes(preceding,[page({lines:[{xPt:30,yPt:198,widthPt:25,heightPt:8}]})]).strokeProof;
  assert.equal(overflow.strokes.find(stroke=>stroke.sourceId==='cargo-bottom').bboxPt[3],206);
  assert.equal(overflow.strokes.find(stroke=>stroke.sourceId==='left').bboxPt[3],206);
});

test('uses the measured strokes belonging to each imported section, allowing whole-point PDF paper sizes', () => {
  const first={...proof,sectionDefinitionId:'first'};
  const later={...proof,sectionDefinitionId:'later',strokes:[makeStroke('later-only',[20,10,179.75,10])]};
  const layout={pages:[first,later]};
  const rendered=projectImportedLayout(layout,[
    page({widthPt:200.25,heightPt:250.89,sectionId:'a'}),page({sectionId:'b'}),
  ],[{definitionId:'first',sectionId:'a'},{definitionId:'later',sectionId:'b'}]);
  assert.equal(rendered.pages[0].borders.length,5);
  assert.deepEqual(rendered.pages[1].borders.map(b=>b.nodeId),['measured-stroke~later-only']);
  assert.throws(()=>projectImportedLayout(layout,[page({heightPt:252,sectionId:'a'})],[{definitionId:'first',sectionId:'a'}]),
    /page sizes differ/);
});
