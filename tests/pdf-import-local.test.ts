import {describe,expect,it} from 'vitest';
import {matchLocalForm,matchScannedForm} from '../runtime/pdf-import/local-form.mjs';

const form = {
  id:'delivery-order-example',
  fingerprint:{sizePt:[600,800],horizontal:[[20,100,580],[20,320,580],[20,620,580]],
    vertical:[[200,320,620],[400,320,620]],labels:[{text:'Delivery Order',boxPt:[300,25,580,75]}]},
  binding:{type:'delivery-order'},
};
const catalog = {version:1,forms:[form]};
const observation = (originalPage:number, bill:string) => ({originalPage,layoutId:'layout-1',
  pageCounter:{current:1,total:1},lines:[{text:'Delivery Order',boxPt:[370,35,540,62]},
    {text:bill,boxPt:[455,125,540,132]}]});
const prepared = () => ({selectedPages:[5,1],evidence:{scanLayouts:{unreadPages:[],groups:[{
  layoutId:'layout-1',sourcePages:[1,5],sizePt:[600,800],horizontal:[[21,100,580],[21,320,580],[21,620,580]],
  vertical:[[200,318,625],[400,318,625]],
}],occurrences:[observation(1,'FIRST-123'),observation(5,'SECOND-456')]}}});

describe('local scanned form matching',()=>{
  it('uses form evidence and preserves selected order even when record values change',()=>{
    const input=prepared();
    input.evidence.scanLayouts.occurrences[1].lines[1].text='DIFFERENT-789';
    expect(matchScannedForm(input,catalog)).toMatchObject({status:'matched',form:{id:form.id},
      pages:[{originalPage:5},{originalPage:1}]});
  });

  it('rejects mismatched labels on any page and extra or displaced cargo columns',()=>{
    const label=prepared();
    label.evidence.scanLayouts.occurrences[1].lines[0].text='Bill of Lading';
    expect(matchScannedForm(label,catalog).status).toBe('unmatched');
    const extra=prepared();
    extra.evidence.scanLayouts.groups[0].vertical.push([300,318,625]);
    expect(matchScannedForm(extra,catalog).status).toBe('unmatched');
    const moved=prepared();
    moved.evidence.scanLayouts.groups[0].vertical[0][0]=230;
    expect(matchScannedForm(moved,catalog).status).toBe('unmatched');
  });

  it('does not bind a continuation page as a separate document or guess between forms',()=>{
    const continued=prepared();
    continued.evidence.scanLayouts.occurrences[1].pageCounter.total=2;
    expect(matchScannedForm(continued,catalog)).toEqual({status:'unmatched',reason:'one-page-per-record-required'});
    expect(matchScannedForm(prepared(),{version:1,forms:[form,{...form,id:'second-form'}]}))
      .toEqual({status:'ambiguous',candidates:[form.id,'second-form']});
  });

  it('matches positioned embedded text and artwork for every native page',()=>{
    const input=prepared();
    const {groups:[geometry],occurrences}=input.evidence.scanLayouts;
    const logoBox=[25,25,155,35];
    const nativeCatalog={version:1,forms:[{...form,fingerprint:{...form.fingerprint,native:{
      labels:[{text:'Carrier footer',boxPt:[100,740,500,790]}],artwork:{logo:logoBox},
    }}}]};
    const native={selectedPages:input.selectedPages,evidence:{localNativePages:occurrences.map(page=>({
      ...page,...geometry,lines:[{text:'Carrier footer',boxPt:[115,750,190,764]}],
      images:[{prepared_asset_key:'asset1',pdf_drawn_box_xywh_pt:[...logoBox]}],
    }))}};
    expect(matchLocalForm(native,nativeCatalog)).toMatchObject({status:'matched',source:'native',form:{id:form.id},
      pages:[{originalPage:5,graphics:[{role:'logo'}]},{originalPage:1,graphics:[{role:'logo'}]}]});
    const wronglyLocated=structuredClone(native);
    wronglyLocated.evidence.localNativePages[0].images[0].pdf_drawn_box_xywh_pt[0]+=20;
    expect(matchLocalForm(wronglyLocated,nativeCatalog).status).toBe('unmatched');
    const wrongGrid=structuredClone(native);
    wrongGrid.evidence.localNativePages[0].vertical[0][0]+=20;
    expect(matchLocalForm(wrongGrid,nativeCatalog).status).toBe('unmatched');
    expect(matchLocalForm({...native,evidence:{...native.evidence,scanLayouts:input.evidence.scanLayouts}},nativeCatalog).status)
      .toBe('unmatched');
  });

  it('matches a mixed selection only when both readers identify the same form and preserves page order',()=>{
    const input=prepared();
    const {groups:[geometry],occurrences}=input.evidence.scanLayouts;
    const logoBox=[25,25,155,35];
    const nativeForm={...form,fingerprint:{...form.fingerprint,native:{
      labels:[{text:'Carrier footer',boxPt:[100,740,500,790]}],artwork:{logo:logoBox},
    }}};
    const mixed={selectedPages:[5,1],evidence:{scanLayouts:{...input.evidence.scanLayouts,occurrences:[occurrences[0]]},
      localNativePages:[{...geometry,...occurrences[1],lines:[{text:'Carrier footer',boxPt:[115,750,190,764]}],
        images:[{prepared_asset_key:'asset1',pdf_drawn_box_xywh_pt:logoBox}]}]}};
    expect(matchLocalForm(mixed,{version:1,forms:[nativeForm]})).toMatchObject({status:'matched',source:'mixed',
      pages:[{originalPage:5,source:'native'},{originalPage:1,source:'scan'}]});
    expect(matchLocalForm({...mixed,selectedPages:[5,3,1]},{version:1,forms:[nativeForm]})).toMatchObject({
      status:'unmatched',pageNumbers:[3],
    });
    const unread=structuredClone(mixed);
    unread.evidence.scanLayouts.occurrences[0].lines[0].text='Unrecognized form';
    expect(matchLocalForm(unread,{version:1,forms:[nativeForm]})).toMatchObject({status:'unmatched',pageNumbers:[1]});
    const headingForm={...nativeForm,binding:{...form.binding,nativeHeading:{}}};
    expect(matchLocalForm(mixed,{version:1,forms:[headingForm]})).toMatchObject({status:'unmatched',pageNumbers:[5,1]});
  });
});
