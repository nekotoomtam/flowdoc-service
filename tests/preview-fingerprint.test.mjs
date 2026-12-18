import {execFile,execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {serialize} from 'node:v8';
import {expect,it,vi} from 'vitest';
import {validateTemplate} from '@flowdoc/core';
import {largePreview,previewFingerprint} from '../dist/authoring/previewFingerprint.js';

vi.mock('node:child_process',async load=>{
  const original=await load();
  return {...original,execFile:vi.fn(original.execFile)};
});
const saved=JSON.parse(readFileSync('examples/srs-template.json','utf8'));
const table=n=>({source:{kind:'authored',fragment:{rootIds:['t'],nodes:{t:{type:'table',rowIds:Array(n).fill('r')}}}}});
const large={sections:[table(2000)]};

it('counts top-level table rows across sections without walking cell contents',()=>{
  expect(largePreview({})).toBe(false);
  expect(largePreview({sections:[null]})).toBe(false);
  expect(largePreview({sections:[table(1999)]})).toBe(false);
  expect(largePreview({sections:[table(800),table(1200)]})).toBe(true);
  expect(largePreview({sections:[{source:{kind:'blank'}}]})).toBe(false);
  expect(largePreview({sections:[{source:{kind:'authored',fragment:{}}}]})).toBe(false);
});
it('keeps small drafts inline and returns the same Core fingerprint in the isolated validator',async()=>{
  const expected=validateTemplate(saved).value.fingerprint;
  expect(await previewFingerprint(saved)).toBe(expected);
  expect(execFile).not.toHaveBeenCalled();
  const out=execFileSync(process.execPath,['dist/authoring/validatePreview.js'],{input:serialize(saved),env:{}});
  expect(out.toString()).toBe(expected);
});
it('never accepts invalid data and never schedules concurrent helpers',async()=>{
  vi.mocked(execFile).mockClear();
  const pending=previewFingerprint(large);
  expect(await previewFingerprint(large)).toBeUndefined();
  expect(await pending).toBeUndefined();
  expect(execFile).toHaveBeenCalledTimes(1);
  expect(execFile.mock.calls[0][2].env).toEqual({});
});
it('still requires validation when the helper cannot start and releases the slot',async()=>{
  vi.mocked(execFile).mockClear().mockImplementationOnce(()=>{throw Error('unavailable')});
  expect(await previewFingerprint(large)).toBeUndefined();
  expect(await previewFingerprint(large)).toBeUndefined();
  expect(execFile).toHaveBeenCalledTimes(2);
});
