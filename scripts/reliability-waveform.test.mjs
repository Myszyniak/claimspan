import assert from 'node:assert/strict';
import test from 'node:test';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {execFileSync,fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {StorageService}=require('../dist-electron/electron/storage.js');
const {ffmpegPath,inspectMedia,generateWaveform,cancelJob}=require('../dist-electron/electron/media.js');
const {hasActiveProjectJob}=require('../dist-electron/electron/ownership.js');
if(process.argv[2]==='waveform-crash-child'){
  const [projectPath,fault]=process.argv.slice(3),source=JSON.parse(await fs.readFile(path.join(projectPath,'media','source.json'),'utf8')),rename=fs.rename;
  fs.rename=async(from,to)=>{await rename(from,to);const journal=path.basename(path.dirname(String(to)))==='.pending'&&String(to).endsWith('.json');
    if(fault==='journal'&&journal||fault==='cache'&&path.basename(String(to))==='overview.json'){process.send({point:fault});await new Promise(()=>{});}
  };
  await generateWaveform(projectPath,source,()=>{});process.exit(0);
}
async function fixture(t,filter,duration=3){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-waveform-regression-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=path.join(root,'source.wav');execFileSync(ffmpegPath(),['-v','error','-f','lavfi','-i',filter,'-t',String(duration),'-c:a','pcm_f32le',file]);
  const hash=()=>fs.readFile(file).then(bytes=>createHash('sha256').update(bytes).digest('hex')),before=await hash();
  const storage=new StorageService(path.join(root,'data')),workspace=path.join(root,'workspace');await storage.initializeWorkspace(workspace);const project=await storage.createProject(workspace,'Waveform Δ',''),source=await inspectMedia(file,'reference',project.path);
  return{root,file,hash,before,storage,project,source};
}
async function generated(value){const events=[];await generateWaveform(value.project.path,value.source,e=>events.push(e));assert.equal(events.at(-1).status,'complete',JSON.stringify(events));assert.equal(await value.hash(),value.before);const bundle=await value.storage.loadProject(value.project.path);assert.equal(bundle.source.waveformReady,true);return bundle.waveformLevels;}
// Independent reference uses decoded full-rate PCM and max across channels for
// each time bucket, not production helpers. No downmix or low-rate resampling.
function expected(file,count,channels){const pcm=execFileSync(ffmpegPath(),['-v','error','-i',file,'-ar','48000','-f','f32le','pipe:1'],{maxBuffer:16*1024*1024}),frames=pcm.length/(4*channels),out=Array(count).fill(0);for(let i=0;i<frames;i++){const bucket=Math.min(count-1,Math.floor(i*count/frames));for(let c=0;c<channels;c++)out[bucket]=Math.max(out[bucket],Math.min(1,Math.abs(pcm.readFloatLE((i*channels+c)*4))));}return out;}
for(const frequency of [100,440,1000])test(`MED-001 actual ${frequency} Hz tone retains measured amplitude at every zoom level`,async t=>{
  const value=await fixture(t,`sine=frequency=${frequency}:sample_rate=48000`),levels=await generated(value);
  for(const samples of Object.values(levels)){const reference=expected(value.file,samples.length,1);assert.ok(samples.every(v=>v>.001),'Continuous tone must not create artificial empty buckets');for(let i=0;i<samples.length;i++)assert.ok(Math.abs(samples[i]-reference[i])<=.000051,`Incorrect peak ${samples[i]} vs ${reference[i]} at ${i}`);}
});
test('MED-001 antiphase stereo remains audible in waveform rather than cancelling in downmix',async t=>{
  const value=await fixture(t,'aevalsrc=0.5*sin(2*PI*440*t)|-0.5*sin(2*PI*440*t):s=48000'),levels=await generated(value);
  for(const samples of Object.values(levels)){const reference=expected(value.file,samples.length,2);for(let i=0;i<samples.length;i++)assert.ok(Math.abs(samples[i]-reference[i])<=.000051);}
});
test('MED-001 silence and burst edges align with independently decoded sample windows',async t=>{
  const value=await fixture(t,"aevalsrc=if(between(t\\,0.75\\,1.5)\\,0.8*sin(2*PI*1000*t)\\,0):s=48000"),levels=await generated(value);
  for(const samples of Object.values(levels)){const reference=expected(value.file,samples.length,1);for(let i=0;i<samples.length;i++)assert.ok(Math.abs(samples[i]-reference[i])<=.000051,`Burst timing mismatch ${i}`);}
});
test('MED-001 delayed audio in a video aligns with the source timeline',async t=>{
  const value=await fixture(t,'sine=frequency=1000:sample_rate=48000',2),video=path.join(value.root,'audio starts at one second.mkv');
  execFileSync(ffmpegPath(),['-v','error','-f','lavfi','-i','color=s=64x64:r=10','-itsoffset','1','-i',value.file,'-t','3','-map','0:v','-map','1:a','-c:v','ffv1','-c:a','pcm_f32le',video]);
  value.source=await inspectMedia(video,'reference',value.project.path);assert.equal(value.source.duration,3);
  const levels=await generated(value);
  for(const samples of Object.values(levels)){
    const at=seconds=>Math.floor(seconds/3*samples.length);
    assert.ok(samples.slice(0,at(.95)).every(v=>v===0),'Timeline before the delayed audio must be silent');
    assert.ok(samples.slice(at(1.1),at(2.9)).every(v=>v>.1),'Audio envelope must occupy its real 1–3 second interval');
  }
});
test('MED-001 sub-frame-length source never allocates more buckets than decoded frames',async t=>{
  const value=await fixture(t,'sine=frequency=1000:sample_rate=48000',.005),levels=await generated(value);
  for(const samples of Object.values(levels)){assert.ok(samples.length<=240);assert.ok(samples.length>0);assert.ok(Math.max(...samples)>.12);}
});
test('MED-001 old or corrupted waveform cache is not reported ready or displayed',async t=>{
  const value=await fixture(t,'sine=frequency=440:sample_rate=48000');await generated(value);
  const metadata=path.join(value.project.path,'cache','waveform','metadata.json');await fs.rm(metadata,{force:true});
  let bundle=await value.storage.loadProject(value.project.path);assert.equal(bundle.source.waveformReady,false);assert.deepEqual(bundle.waveform,[]);
  await generated(value);await fs.writeFile(path.join(value.project.path,'cache','waveform','detail.json'),'["broken"]');
  bundle=await value.storage.loadProject(value.project.path);assert.equal(bundle.source.waveformReady,false);assert.deepEqual(bundle.waveformLevels.detail,[]);
  await generated(value);
});
test('MED-001 cancellation never marks incomplete cache ready, immediate retry succeeds',async t=>{
  const value=await fixture(t,'sine=frequency=1000:sample_rate=48000',10),events=[];
  await assert.rejects(generateWaveform(value.project.path,value.source,e=>{events.push(e);if(e.status==='progress')cancelJob(e.id);}));
  assert.equal(events.at(-1).status,'cancelled');assert.equal(hasActiveProjectJob(value.project.path,'waveform'),false);assert.equal((await value.storage.loadProject(value.project.path)).source.waveformReady,false);
  await generated(value);
});
test('MED-001 long audio uses bounded streaming memory and retains time coverage',async t=>{
  const value=await fixture(t,'sine=frequency=1000:sample_rate=48000',180),baseline=process.memoryUsage().rss;let peak=baseline;
  const timer=setInterval(()=>peak=Math.max(peak,process.memoryUsage().rss),10);t.after(()=>clearInterval(timer));
  const levels=await generated(value);clearInterval(timer);
  for(const samples of Object.values(levels)){assert.ok(samples.length<=192000);assert.ok(samples.every(v=>v>.12));}
  assert.ok(peak-baseline<96*1024*1024,`Waveform RSS delta ${(peak-baseline)/1024**2} MiB`);
});
for(const fault of ['journal','cache'])test(`MED-001 SIGKILL at ${fault} commit recovers one complete cache generation`,async t=>{
  const value=await fixture(t,'sine=frequency=1000:sample_rate=48000');
  const child=fork(fileURLToPath(import.meta.url),['waveform-crash-child',value.project.path,fault],{stdio:['ignore','pipe','pipe','ipc']});let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
  try{await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error(`Waveform fault point not reached: ${stderr}`)),15000);child.once('message',()=>{clearTimeout(timer);resolve();});child.once('exit',code=>{clearTimeout(timer);reject(new Error(`Waveform child exited ${code}: ${stderr}`));});child.once('error',reject);});}
  finally{const exited=new Promise(resolve=>child.once('exit',resolve));if(child.exitCode===null){child.kill('SIGKILL');await exited;}}
  const bundle=await value.storage.loadProject(value.project.path);assert.equal(bundle.source.waveformReady,true);
  for(const samples of Object.values(bundle.waveformLevels)){assert.ok(samples.length>0);assert.ok(samples.every(v=>v>.12));}
  assert.equal(await value.hash(),value.before);assert.deepEqual(await fs.readdir(path.join(value.project.path,'.pending')),[]);
});
