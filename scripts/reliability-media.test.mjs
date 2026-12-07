import assert from 'node:assert/strict';
import test from 'node:test';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {StorageService}=require('../dist-electron/electron/storage.js');
const {writeSrt}=require('../dist-electron/electron/media.js');
const {parseSubtitle,importSubtitle}=require('../dist-electron/electron/transcription.js');

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-media-regression-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const workspace=path.join(root,'workspace'),storage=new StorageService(path.join(root,'data'));await storage.initializeWorkspace(workspace);
  const project=await storage.createProject(workspace,'SRT Δ 海洋','');return{root,storage,project,file:path.join(project.path,'transcript','transcript.srt')};
}

test('MED-002 real SRT writer carries fractional milliseconds through second/minute/hour boundaries',async t=>{
  const value=await fixture(t),times=[0,.00049,.0005,.99949,.9995,.9999,1.9996,59.9999,3599.9999,86399.9999,315575998.7999];
  let seed=112359;for(let i=0;i<1500;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;times.push((seed%1000000)+.9995+(i%5)*.0001);}
  const chunks=times.map((start,i)=>({start,end:start+1.2,text:`Boundary ${i} 海洋 Ελληνικά`}));
  await writeSrt(value.project.path,chunks);const text=await fs.readFile(value.file,'utf8'),roundtrip=parseSubtitle(text);
  assert.equal(roundtrip.chunks.length,chunks.length);assert.doesNotMatch(text,/,1000/);
  for(const line of text.split('\n').filter(l=>l.includes('-->')))assert.match(line,/^\d{2,}:[0-5]\d:[0-5]\d,\d{3} --> \d{2,}:[0-5]\d:[0-5]\d,\d{3}$/);
  for(let i=0;i<chunks.length;i++)for(const key of ['start','end']){
    assert.ok(Math.abs(roundtrip.chunks[i][key]-chunks[i][key])<=.0005001,`Rounding drift at ${chunks[i][key]}`);
    assert.ok(Math.abs(roundtrip.chunks[i][key]-Math.round(chunks[i][key]*1000)/1000)<.0000001);
  }
});

test('MED-002 actual subtitle import preserves canonical time and emits a valid millisecond companion',async t=>{
  const value=await fixture(t),input=path.join(value.root,'precise.vtt');
  const original='WEBVTT\n\n00:00:59.9999 --> 00:01:01.2000\nExact boundary evidence\n';await fs.writeFile(input,original);
  const imported=await importSubtitle(value.project.path,input),srt=await fs.readFile(value.file,'utf8'),roundtrip=parseSubtitle(srt);
  assert.equal(imported.chunks[0].start,59.9999);assert.equal(roundtrip.chunks[0].start,60);assert.match(srt,/00:01:00,000 --> 00:01:01,200/);
  const reopened=await value.storage.loadProject(value.project.path);assert.equal(reopened.transcript.chunks[0].start,59.9999);assert.equal(await fs.readFile(input,'utf8'),original);
  await writeSrt(value.project.path,roundtrip.chunks);assert.equal(await fs.readFile(value.file,'utf8'),srt,'Second export is byte-stable');
});

test('MED-002 invalid timestamp export fails without replacing the previous SRT',async t=>{
  const value=await fixture(t);await writeSrt(value.project.path,[{text:'original',start:0,end:1}]);const original=await fs.readFile(value.file,'utf8');
  for(const [start,end] of [[NaN,1],[0,Infinity],[-1,2],[2,1]]){
    await assert.rejects(writeSrt(value.project.path,[{text:'invalid',start,end}]));assert.equal(await fs.readFile(value.file,'utf8'),original);
  }
});
