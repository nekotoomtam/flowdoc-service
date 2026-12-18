import {createHash} from 'node:crypto';
import {expect,it} from 'vitest';
import {hashPages} from '../trials/permission/preview-page.mjs';

it('preserves the whole JSON layout digest including page order and Unicode',()=>{
  const pages=Array.from({length:173},(_,i)=>({index:i,items:[{text:'ทดสอบ\n"📄"',x:i/3,y:null}]}));
  for(const data of [[],[undefined,null],pages]){
    expect(hashPages(data)).toBe(createHash('sha256').update(JSON.stringify(data)).digest('hex'));
  }
  const original=hashPages(pages);
  expect(hashPages(pages.reverse())).not.toBe(original);
  pages.reverse()[172].items[0].text+='x';
  expect(hashPages(pages)).not.toBe(original);
});
