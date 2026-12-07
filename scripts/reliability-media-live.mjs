import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec = promisify(execFile);
// Real FFmpeg and optional actual inference, never automatic runtime/model setup.
// Set CLAIMSPAN_MEDIA_LIVE_FIXTURES to a WAV manifest directory and provide
// CLAIMSPAN_MEDIA_PYTHON + local CLAIMSPAN_MEDIA_TINY_EN_MODEL/TINY_MODEL paths.
// Missing inference prerequisites are SKIPPED; CLAIMSPAN_REQUIRE_LIVE_TRANSCRIPTION=1
// turns this into BLOCKED. Windows can reuse portable WAV fixtures from Linux.
const root=process.env.CLAIMSPAN_TEST_APP_ROOT||path.resolve(import.meta.dirname,'..');
const output=process.env.CLAIMSPAN_TEST_OUTPUT||await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-media-live-'));
await fs.mkdir(output,{recursive:true});
await fs.writeFile(path.join(output,'.media-live-owned'),new Date().toISOString(),{flag:'wx'});
const require=createRequire(root+'/package.json');
const {StorageService}=require(root+'/dist-electron/electron/storage.js');
const media=require(root+'/dist-electron/electron/media.js');
const {TRANSCRIPTION_HELPER,commitTranscript,importSubtitle,parseSubtitle}=require(root+'/dist-electron/electron/transcription.js');
const {validateTranscript}=require(root+'/dist-electron/electron/validation.js');
const python=process.env.CLAIMSPAN_MEDIA_PYTHON;
const ffmpeg=media.ffmpegPath(),ffprobe=media.ffprobePath();
const report={output,startedAt:new Date().toISOString(),platform:process.platform,runtimeReuse:{python,freshInstallation:false,freshModelDownload:false},cases:[]};
const hash=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
report.loadedCode=await Promise.all(['media','transcription','storage','validation'].map(async name=>{const file=path.join(root,'dist-electron/electron',name+'.js');return{file,sha256:await hash(file)};}));
const fixtureRoot=process.env.CLAIMSPAN_MEDIA_LIVE_FIXTURES,requireLive=process.env.CLAIMSPAN_REQUIRE_LIVE_TRANSCRIPTION==='1';
let fixtures=[];
try{
  if(requireLive)assert.ok(fixtureRoot&&python,'Required live inference needs explicit fixture directory and native Python runtime');
  if(fixtureRoot&&python){
    fixtures=JSON.parse(await fs.readFile(path.join(fixtureRoot,'manifest.json'),'utf8'));assert.ok(Array.isArray(fixtures)&&fixtures.length>0,'Speech fixture manifest must not be empty');
    for(const fixture of fixtures){
      assert.ok(['en','es','de'].includes(fixture.language));assert.equal(fixture.model,fixture.language==='en'?'tiny.en':'tiny');
      assert.ok(typeof fixture.expected==='string'&&fixture.expected.trim());assert.ok(Number.isFinite(fixture.seconds)&&fixture.seconds>0);
      assert.ok(Number.isFinite(fixture.maxWordErrorRate)&&fixture.maxWordErrorRate>=0&&fixture.maxWordErrorRate<=.65,'Do not weaken fixture WER bounds');
      assert.match(fixture.sha256,/^[a-f0-9]{64}$/);assert.equal(fixture.snrDb,fixture.language==='en'?12:null);
    }
    if(requireLive)assert.deepEqual(fixtures.map(f=>f.language).sort(),['de','en','es'],'Required campaign needs exactly noisy English, Spanish and German cases');
  }
}catch(error){
  report.cases.push({name:'Live inference prerequisites',status:'BLOCKED',error:String(error)});report.finishedAt=new Date().toISOString();
  await fs.writeFile(path.join(output,'results.json'),JSON.stringify(report,null,2));console.error(JSON.stringify(report.cases));process.exit(1);
}
const storage=new StorageService(path.join(output,'appdata')),workspace=path.join(output,'workspace');await storage.initializeWorkspace(workspace);
const run=async(command,args,options={})=>exec(command,args,{cwd:root,timeout:300000,maxBuffer:16*1024*1024,env:{...process.env,OMP_NUM_THREADS:'2',OPENBLAS_NUM_THREADS:'2',MKL_NUM_THREADS:'2',HF_HOME:path.join(output,'hf-home'),HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',HF_HUB_DISABLE_IMPLICIT_TOKEN:'1',HF_TOKEN:''},...options});
const step=async(name,work)=>{let result;const start=Date.now();try{result={name,status:'PASS',...await work()};}catch(error){result={name,status:'FAIL',error:String(error),stack:error.stack};}result.elapsedMs=Date.now()-start;report.cases.push(result);await fs.writeFile(path.join(output,'results.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(result));};
const markerTimes=[5,1805,3605],duration=3610,sourceFile=path.join(output,'one-hour-marker-source.mkv');
let project,source;
await step('one-hour independent source/proxy/waveform/clip synchronization',async()=>{
  const expression='between(mod(t,1800),5,5.5)';
  await run(ffmpeg,['-v','error','-f','lavfi','-i',`color=c=black:s=64x64:r=2:d=${duration},drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='${expression}'`,'-f','lavfi','-i',`aevalsrc=if(between(mod(t\\,1800)\\,5\\,5.25)\\,0.6*sin(2*PI*1000*t)\\,0):s=16000:d=${duration}`,'-c:v','ffv1','-c:a','flac','-threads','2',sourceFile]);
  const probe=async file=>JSON.parse((await run(ffprobe,['-v','error','-show_streams','-show_format','-of','json',file])).stdout);
  const originalProbe=await probe(sourceFile);assert.equal(originalProbe.streams.find(s=>s.codec_type==='video').codec_name,'ffv1');assert.equal(originalProbe.streams.find(s=>s.codec_type==='audio').codec_name,'flac');assert.equal(Number(originalProbe.format.duration),duration);
  const sourceSha=await hash(sourceFile);
  project=await storage.createProject(workspace,'One hour media sync Δ','Independent flash/tone markers at 5/1805/3605 seconds');
  source=await media.inspectMedia(sourceFile,'reference',project.path);assert.ok(Math.abs(source.duration-duration)<.01);
  const events=[],times={};let start=Date.now();
  const proxied=await media.buildProxy(project.path,source,event=>events.push(event));times.proxyMs=Date.now()-start;assert.equal(proxied.proxy.status,'ready');
  const proxyProbe=await probe(proxied.proxy.path);assert.equal(proxyProbe.streams.find(s=>s.codec_type==='video').codec_name,'h264');assert.equal(proxyProbe.streams.find(s=>s.codec_type==='audio').codec_name,'aac');assert.ok(Math.abs(Number(proxyProbe.format.duration)-duration)<.05);
  start=Date.now();await media.generateWaveform(project.path,proxied,event=>events.push(event));times.waveformMs=Date.now()-start;
  const bundle=await storage.loadProject(project.path);assert.equal(bundle.source.waveformReady,true);
  const detail=bundle.waveformLevels.detail,bucketSeconds=duration/detail.length;
  for(const t of markerTimes){
    const index=Math.floor(t/duration*detail.length),radius=Math.ceil(.3/bucketSeconds)+1;
    assert.ok(Math.max(...detail.slice(index,index+radius))>.5,`Missing waveform marker ${t}`);
    assert.ok(detail.slice(Math.floor((t-2)/duration*detail.length),Math.floor((t-1)/duration*detail.length)).every(x=>x<.001),`Unexpected pre-marker audio ${t}`);
  }
  async function sample(file,start){
    // Do not seek to zero: FFmpeg input -ss 0 on AAC drops its priming twice.
    // Full decode preserves edit-list/skip_samples presentation timestamps.
    const audio=await run(ffmpeg,['-v','error',...(start>0?['-ss',String(start)]:[]),'-i',file,'-t','3','-vn','-ac','1','-ar','16000','-f','f32le','pipe:1'],{encoding:'buffer'});
    let first=-1;for(let i=0;i<audio.stdout.length/4;i++)if(Math.abs(audio.stdout.readFloatLE(i*4))>.1){first=i/16000;break;}
    const video=await run(ffmpeg,['-v','error','-ss',String(start),'-i',file,'-t','3','-an','-vf','scale=1:1','-pix_fmt','gray','-f','rawvideo','pipe:1'],{encoding:'buffer'});
    const values=[...video.stdout],bright=values.findIndex(x=>x>200);assert.ok(bright>=0,'Missing white marker');
    return{audioOnset:first,videoOnset:bright/2,videoLuma:values};
  }
  const sync=[];
  for(const t of markerTimes){const original=await sample(sourceFile,t-1),proxy=await sample(proxied.proxy.path,t-1);
    for(const [kind,value] of Object.entries({original,proxy})){assert.ok(Math.abs(value.audioOnset-1)<=.05,`${kind} audio drift at ${t}: ${value.audioOnset}`);assert.equal(value.videoOnset,1);assert.ok(Math.abs(value.videoOnset-value.audioOnset)<=.05);}
    sync.push({at:t,original,proxy});
  }
  const clip=await media.exportClip({projectPath:project.path,start:3604,end:3607,filename:'hour-boundary.mp4',quality:'high'},event=>events.push(event));
  const clipSample=await sample(clip.path,0);assert.ok(Math.abs(clipSample.audioOnset-1)<=.05);assert.equal(clipSample.videoOnset,1);
  const clipProbe=JSON.parse((await run(ffprobe,['-v','error','-show_format','-of','json',clip.path])).stdout);assert.ok(Math.abs(Number(clipProbe.format.duration)-3)<.1);
  assert.equal(await hash(sourceFile),sourceSha);await fs.writeFile(path.join(output,'long-media-events.json'),JSON.stringify(events,null,2));
  return{duration,sourceFile,sourceSha256:sourceSha,project:project.path,proxy:proxied.proxy.path,probedCodecs:{source:originalProbe.streams.map(s=>s.codec_name),proxy:proxyProbe.streams.map(s=>s.codec_name)},sourceBytes:(await fs.stat(sourceFile)).size,proxyBytes:proxied.proxy.sizeBytes,times,waveformBuckets:detail.length,bucketSeconds,sync,clip:{...clip,sample:clipSample,duration:Number(clipProbe.format.duration)}};
});
await step('multilingual Unicode subtitle provenance and hour-boundary SRT persistence',async()=>{
  project ||= await storage.createProject(workspace,'Unicode provenance','');
  const file=path.join(output,'unicode-hour.vtt'),texts=['Żółć i źródła: badacz sprawdza każdy dokument.','Исследователь проверяет доказательства и сохраняет источник.','证据必须保留原始时间和文字。','العربية: يجب الحفاظ على المصدر والتوقيت.','Ελληνικά: Η έρευνα διατηρεί την πηγή.'];
  const stamps=[['00:59:59.9999','01:00:01.5000'],['01:00:01.5000','01:00:03.0000'],['01:00:03.0000','01:00:04.0000'],['01:00:04.0000','01:00:05.0000'],['01:00:05.0000','01:00:06.0000']];
  await fs.writeFile(file,'WEBVTT\n\n'+texts.map((text,i)=>`${stamps[i][0]} --> ${stamps[i][1]}\n${text}\n`).join('\n'));
  const before=await hash(file),transcript=await importSubtitle(project.path,file);validateTranscript(transcript);
  assert.deepEqual(transcript.chunks.map(c=>c.text),texts);assert.equal(transcript.chunks[0].start,3599.9999);
  for(const chunk of transcript.chunks){const words=transcript.words.filter(w=>chunk.wordIds.includes(w.id));assert.ok(words.length>0);assert.equal(words.map(w=>w.text).join(' '),chunk.text);assert.ok(words.every(w=>w.start>=chunk.start&&w.end<=chunk.end));}
  const chosen=transcript.chunks[1],segment={id:'SEG-0001',laneId:'lane-unicode-provenance',title:chosen.text,start:chosen.start,end:chosen.end,transcriptSnapshot:chosen.text,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'Unreviewed',tags:[],sources:[],clips:[],codex:{cwd:project.path,status:'disabled'},aiProvider:'none'};
  await storage.saveSegment(project.path,segment);const reopened=await storage.loadProject(project.path);assert.equal(reopened.segments.find(s=>s.id==='SEG-0001').transcriptSnapshot,texts[1]);assert.deepEqual(reopened.transcript,transcript);
  const srt=await fs.readFile(path.join(project.path,'transcript','transcript.srt'),'utf8'),parsed=parseSubtitle(srt);assert.equal(parsed.chunks[0].start,3600);assert.deepEqual(parsed.chunks.map(c=>c.text),texts);assert.equal(await hash(file),before);
  return{languages:['pl','ru','zh','ar','el'],chunks:transcript.chunks.length,words:transcript.words.length,exactCanonicalStart:transcript.chunks[0].start,roundedSrtStart:parsed.chunks[0].start,preservedText:texts,segmentSnapshot:segment.transcriptSnapshot,sourceSha256:before};
});
if(!fixtureRoot||!python){
  report.cases.push({name:'Actual noisy/multilingual inference',status:process.env.CLAIMSPAN_REQUIRE_LIVE_TRANSCRIPTION==='1'?'BLOCKED':'SKIPPED',reason:'Explicit fixture directory and seeded runtime required; nothing downloaded.'});
}else for(const fixture of fixtures)await step(`Actual ${fixture.language} ${fixture.snrDb===null?'clean':fixture.snrDb+'dB noisy'} CPU inference`,async()=>{
  const text=fixture.expected,file=path.resolve(fixtureRoot,fixture.file);assert.equal(path.dirname(file),path.resolve(fixtureRoot));
  const sourceSha=await hash(file);assert.equal(sourceSha,fixture.sha256);
  const helper=path.join(output,'actual-transcription-helper.py');await fs.writeFile(helper,TRANSCRIPTION_HELPER);
  const destination=path.join(output,fixture.language+'-transcript.json');
  const modelPath=fixture.model==='tiny.en'?process.env.CLAIMSPAN_MEDIA_TINY_EN_MODEL:process.env.CLAIMSPAN_MEDIA_TINY_MODEL;
  assert.ok(modelPath&&path.isAbsolute(modelPath),'Explicit local model directory required');await fs.access(path.join(modelPath,'model.bin'));
  const started=Date.now(),execution=await run(python,[helper,'--input',file,'--output',destination,'--model',modelPath,'--device','cpu','--models',path.join(output,'unused-model-cache')]);
  await fs.writeFile(path.join(output,fixture.language+'-stdout.jsonl'),execution.stdout);await fs.writeFile(path.join(output,fixture.language+'-stderr.txt'),execution.stderr);
  const transcript=JSON.parse(await fs.readFile(destination,'utf8'));validateTranscript(transcript);assert.equal(transcript.complete,true);assert.equal(transcript.language,fixture.language);assert.ok(transcript.words.length>8);assert.ok(transcript.words.every((w,i)=>w.start>=0&&w.end>=w.start&&w.end<=fixture.seconds+.05&&(i===0||w.start>=transcript.words[i-1].start)));
  const normal=s=>s.toLocaleLowerCase(fixture.language).normalize('NFC').replace(/[^\p{L}\p{N}\s]/gu,' ').trim().split(/\s+/),expected=normal(text),actual=normal(transcript.words.map(w=>w.text).join(' '));
  const row=Array.from({length:actual.length+1},(_,i)=>i);for(let i=1;i<=expected.length;i++){let diagonal=row[0];row[0]=i;for(let j=1;j<=actual.length;j++){const above=row[j];row[j]=Math.min(row[j]+1,row[j-1]+1,diagonal+(expected[i-1]===actual[j-1]?0:1));diagonal=above;}}
  const wer=row.at(-1)/expected.length;assert.ok(wer<=fixture.maxWordErrorRate,`Tiny ${fixture.language} WER ${wer}`);
  const inferenceProject=await storage.createProject(workspace,'Inference '+fixture.language,'Real helper reused runtime; cached local model');await media.inspectMedia(file,'reference',inferenceProject.path);await commitTranscript(inferenceProject.path,transcript,'inference');assert.deepEqual((await storage.loadProject(inferenceProject.path)).transcript,transcript);assert.equal(await hash(file),sourceSha);
  const srt=parseSubtitle(await fs.readFile(path.join(inferenceProject.path,'transcript','transcript.srt'),'utf8'));assert.deepEqual(srt.chunks.map(c=>c.text),transcript.chunks.map(c=>c.text));for(let i=0;i<srt.chunks.length;i++)for(const field of['start','end'])assert.ok(Math.abs(srt.chunks[i][field]-transcript.chunks[i][field])<=.00050001);
  return{fixture,model:fixture.model,modelPath,device:'cpu',runtimeSeed:true,modelCached:true,inferenceMs:Date.now()-started,wordErrorRate:wer,qualityNote:'Functional/timing regression using synthetic speech and tiny models, not transcription-quality certification.',text:transcript.words.map(w=>w.text).join(' '),words:transcript.words.length,language:transcript.language,sourceSha256:sourceSha,canonicalProject:inferenceProject.path};
});
report.finishedAt=new Date().toISOString();await fs.writeFile(path.join(output,'results.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({output,results:report.cases.map(c=>({name:c.name,status:c.status}))}));
if(report.cases.some(c=>c.status==='FAIL'||c.status==='BLOCKED'))process.exitCode=1;
