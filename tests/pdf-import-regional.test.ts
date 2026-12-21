import {describe,expect,it,vi} from 'vitest';
import {applyRegionalChoices,applyRegionalEvidence,buildRegionalRequest,planRegionalOcr} from '../runtime/pdf-import/local-region.mjs';

const recipient=[20,100,300,220];
const image=(box:number[])=>({pdf_drawn_box_xywh_pt:box,prepared_asset_key:'asset1'});
const match={source:'native',form:{binding:{headerFields:{consignee:recipient},regionalOcr:['consignee']}},pages:[
  {originalPage:1,images:[image([20,25,100,35])],graphics:[]},
  {originalPage:13,images:[image([26,119,170,26]),image([461,650,100,45])],graphics:[{...image([461,650,100,45]),role:'signature'}]},
]};
const job={taskId:'page_13:header:consignee',filePage:2,sourcePage:13,field:'consignee',boxPt:[26,119,196,145]};
const read={...job,state:'read',value:'Visible Recipient',cropFile:'regional-1.png',ocrMs:18};
const draft=(consignee:string)=>({definition:{sections:[{header:{inputSchema:{fields:{consignee:{type:'string',required:true}}}}}]},
  sampleRequest:{sections:[{instanceKey:'page_1',header:{consignee:'First Recipient',billOfLading:'11111'}},
    {instanceKey:'page_13',header:{consignee,billOfLading:'22222'}}]}});

describe('registered form regional OCR',()=>{
  it('plans only images actually covering registered fields on their own pages',()=>{
    expect(planRegionalOcr(match)).toEqual([job]);
    expect(planRegionalOcr({...match,source:'scan'})).toEqual([]);
  });

  it('uses an OCR-only value or deduplicates equivalent values locally',()=>{
    for(const direct of ['', 'Visible\nRecipient']){
      const candidate=draft(direct);
      expect(applyRegionalEvidence(candidate,[read]).tasks).toEqual([]);
      expect(candidate.sampleRequest.sections[1].header.consignee.replace(/\s+/g,' ')).toBe('Visible Recipient');
    }
  });

  it('isolates a conflicting field in one unsent request and constrains a simulated answer',async()=>{
    const candidate=draft('Hidden Recipient');
    const {tasks,review}=applyRegionalEvidence(candidate,[read]);
    expect(review).toHaveLength(1);
    expect(candidate.sampleRequest.sections[1].header.consignee).toBe('');
    const imageBytes=vi.fn(async()=>Buffer.from('one crop'));
    const request=await buildRegionalRequest(tasks,imageBytes);
    expect(imageBytes).toHaveBeenCalledExactlyOnceWith(read.cropFile);
    const content=request.input[0].content;
    expect(content).toHaveLength(2);
    expect(JSON.parse(content[0].text).tasks).toHaveLength(1);
    expect(JSON.stringify(request)).not.toContain('First Recipient');
    expect(JSON.stringify(request)).not.toContain('22222');
    expect(()=>applyRegionalChoices(candidate,tasks,[{taskId:'different',decision:'choose',candidateId:'ocr'}])).toThrow();
    expect(()=>applyRegionalChoices(candidate,tasks,[{taskId:job.taskId,decision:'choose',candidateId:'fabricated'}])).toThrow();
    const resolved=applyRegionalChoices(candidate,tasks,[{taskId:job.taskId,decision:'choose',candidateId:'ocr'}]);
    expect(resolved.sampleRequest.sections.map(record=>record.header)).toEqual([
      {consignee:'First Recipient',billOfLading:'11111'},{consignee:'Visible Recipient',billOfLading:'22222'},
    ]);
    expect(candidate.sampleRequest.sections[1].header.consignee).toBe('');
  });
});
