import assert from 'node:assert/strict';
import {test} from 'vitest';
import * as core from '@flowdoc/core';
import {composePlannedPage} from '../runtime/pdf-import/layout-compose.mjs';

function line(text, x, y, width) {
  const bboxPt=[x,y,x+width,y+12];
  return {text,bboxPt,baselinePt:null,textIds:[text],runs:[{text,bboxPt,styleId:'source'}]};
}

test('ruled table keeps a common first-line height and preserves later spacing independently',()=>{
  const columns=[24,104,184].map((x,i)=>({leftPt:x,rightPt:x+80,heading:{lines:[line(`Heading ${i+1}`,x+4,110,40)]}}));
  const lines=[
    [line('Item A',28,145,28),line('Detail A',28,164,34)],
    [line('1,400',108,145.05,19),line('Boxes',108,169,25)],
    [line('15.50',188,151,22)],
  ];
  const plan={status:'planned',page:{sizePt:[595.276,841.89],pageNumber:1},
    styles:[{id:'source',fontSizePt:12}],relationships:[],graphics:{images:[],assets:[],strokes:[]},
    review:{unknownReadingBlockIds:[],unassignedTextIds:[],unresolved:[]},
    upper:{bboxPt:[24,40,264,100],policy:'first_page_only',blocks:[]},
    closing:{bboxPt:[24,290,264,320],blocks:[],regions:[]},
    table:{basis:'ruled_heading',bboxPt:[24,100,264,290],columns,
      records:[{sourceId:'record',cells:lines.map(lines=>({lines,alignment:{mode:'left'}}))}],
      summary:[{policy:'last_page_only',lines:[line('Summary',28,255,30)]}]},
  };
  const result=composePlannedPage(plan,core);
  assert.equal(result.status,'preview',JSON.stringify(result.issues??result.reasons));
  const {definition}=result.draft;
  const {nodes}=definition.sections[0].source.fragment;
  const row=nodes[nodes[result.proof.tableNodeId].rowIds[1]];
  const cells=row.cellIds.map(id=>nodes[id]);
  const blocks=cells.map(cell=>cell.childIds.map(id=>nodes[id]));
  const firstStyles=blocks.map(([block])=>definition.styles[block.props.textStyleId]);
  assert.equal(firstStyles[0].lineHeightPt,firstStyles[1].lineHeightPt);
  assert.ok(firstStyles[0].lineHeightPt<19);
  assert.deepEqual(blocks[0].map(block=>block.children.map(child=>child.key)),[['col1'],[],['col1Line2']]);
  assert.deepEqual(blocks[1].map(block=>block.children.map(child=>child.key)),[['col2'],[],['col2Line2']]);
  assert.ok(cells[2].props.padding.top.value-cells[0].props.padding.top.value>5);
});
