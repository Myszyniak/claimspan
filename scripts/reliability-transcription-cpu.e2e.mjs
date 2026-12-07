// Real opt-in runtime download and CPU inference through the actual Electron UI.
// Supply a known speech WAV; never reuse a user workspace or runtime/profile.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {promises as fs} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
const fixture=process.env.CLAIMSPAN_SPEECH_FIXTURE;
if(!fixture)throw new Error('CLAIMSPAN_SPEECH_FIXTURE must point to the known-speech.wav fixture from targeted-transcription');
const expected='This is a controlled claimspan transcription test. The researcher reviews the evidence, checks every timestamp, and saves the final segment. The original source remains unchanged. After restart, the transcript and the research segment must still be available in the project.';
const output=process.env.CLAIMSPAN_TEST_OUTPUT||await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-cpu-live-'));
process.env.CLAIMSPAN_TEST_OUTPUT=output;
process.env.CLAIMSPAN_TEST_MEDIA_FILES=JSON.stringify([fixture]);
const server=net.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));process.env.CLAIMSPAN_TEST_CDP_PORT=String(server.address().port);await new Promise(r=>server.close(r));
const {find,wait,artifacts}=await import('./reliability-ui-harness.mjs');
const {processTree,startXvfb}=await import('./e2e-platform.mjs');
await fs.mkdir(artifacts,{recursive:true});
const hash=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
const before=await hash(fixture),results=[];let p,home,child,xvfb,rootPid;
const normalize=t=>t.toLowerCase().replace(/[^a-z0-9\s]/g,' ').split(/\s+/).filter(Boolean);
function distance(a,b){const row=Array.from({length:b.length+1},(_,i)=>i);for(let i=1;i<=a.length;i++){let diagonal=row[0];row[0]=i;for(let j=1;j<=b.length;j++){const previous=row[j];row[j]=Math.min(row[j]+1,row[j-1]+1,diagonal+(a[i-1]===b[j-1]?0:1));diagonal=previous;}}return row[b.length];}
async function record(name,detail){results.push({name,status:'PASS',detail});console.log(name);await persist();}
async function persist(){await fs.writeFile(path.join(artifacts,'results.json'),JSON.stringify({platform:process.platform,output,fixture,results},null,2));}
try{
 if(process.platform!=='win32'){xvfb=await startXvfb();process.env.DISPLAY=xvfb.display;}
 child=spawn(process.execPath,[path.join(import.meta.dirname,'reliability-ui-harness.mjs'),'start'],{env:process.env,stdio:['ignore','pipe','pipe']});
 for(const stream of[child.stdout,child.stderr])stream.on('data',c=>fs.appendFile(path.join(artifacts,'harness.log'),c).catch(()=>{}));
 p=await find('!!document.querySelector(".expanded-text [data-word-index]")',60000);
 rootPid=JSON.parse(await fs.readFile(path.join(output,'state.json'),'utf8')).electron;
 const runtimeRoot=path.join(output,'workspace','.claimspan','runtime','transcription');
 await assert.rejects(fs.access(path.join(runtimeRoot,'active.json')));
 await p.click('[title="Settings"]');
 async function select(label,value){await p.eval(`(()=>{const e=[...document.querySelectorAll('.settings-fields label')].find(e=>e.textContent.trim().startsWith(${JSON.stringify(label)})).querySelector('select');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));})()`);}
 await select('Transcription model','tiny.en');await select('Transcription device','cpu');
 await p.until('[...document.querySelectorAll(".settings-modal button")].some(e=>e.textContent.includes("Setup / update local transcription"))','diagnostics finished and fresh setup offered',60000);
 const setupStarted=Date.now();await p.text('Setup / update local transcription','document.querySelector(".settings-modal")');
 await p.until('document.querySelector(".status-line")?.innerText.includes("Local transcription is ready.")','fresh managed runtime setup',900000);
 const active=JSON.parse(await fs.readFile(path.join(runtimeRoot,'active.json'),'utf8'));
 await record('Fresh managed transcription runtime installed through Settings',{setupMs:Date.now()-setupStarted,active,runtimeSeed:null});
 await p.text('Save settings','document.querySelector(".settings-modal")');await p.until('document.querySelector(".status-line")?.innerText.includes("Settings saved")','settings saved');await p.text('Close','document.querySelector(".settings-modal")');
 home=await find('document.body.innerText.includes("Your research")');await home.text('New Project');await home.fill('.modal input','Fresh CPU speech');await home.text('Create Project','document.querySelector(".modal")');
 p.close();p=await find('document.querySelector(".project-identity")?.innerText.includes("Fresh CPU speech")');
 const projectPath=await p.eval('window.claimspanApi.getWindowState().then(s=>s.projectPath)');
 await p.text('Add Source Media');await p.until('!!document.querySelector(".modal")','source choice');await p.text('Add Source Media','document.querySelector(".modal")');await p.until('!!document.querySelector(".timeline-frame")','speech imported',30000);
 const started=Date.now();await p.physicalClick('[aria-label="Start local transcription"]');
 let transcript;const samples=[];const deadline=Date.now()+900000;
 while(Date.now()<deadline){
  const toast=await p.eval('document.querySelector(".toast.error-box")?.innerText||""');if(toast)throw new Error(toast);
  transcript=await fs.readFile(path.join(projectPath,'transcript','transcript.json'),'utf8').then(JSON.parse).catch(()=>null);
  samples.push({elapsedMs:Date.now()-started,processes:await processTree(rootPid),activity:await p.eval('document.querySelector(".activity-bar")?.innerText||""')});
  if(transcript?.complete)break;await wait(1000);
 }
 await fs.writeFile(path.join(artifacts,'samples.json'),JSON.stringify(samples,null,2));
 assert.ok(transcript?.complete,'Real CPU transcription must complete');
 const words=transcript.words;assert.ok(words.length>20);assert.ok(words.every((w,i)=>Number.isFinite(w.start)&&Number.isFinite(w.end)&&w.start>=0&&w.end>=w.start&&(!i||w.start>=words[i-1].start)));
 const text=words.map(w=>w.text).join(' '),wer=distance(normalize(expected),normalize(text))/normalize(expected).length;assert.ok(wer<=.65,'Known speech word error rate '+wer);
 assert.equal(await hash(fixture),before);
 const reopened=await p.eval(`window.claimspanApi.loadProject(${JSON.stringify(projectPath)})`);assert.deepEqual(reopened.transcript.words,words);
 await p.shot('real-cpu-transcript');await record('Actual CPU speech inference persists ordered timestamps and unchanged source',{elapsedMs:Date.now()-started,text,wordErrorRate:wer,words:words.length,sourceSha256:before,projectPath});
 await p.eval('window.claimspanApi.quit();true');await wait(2000);const remaining=await processTree(rootPid);assert.deepEqual(remaining,[],'Owned processes must finish after native quit');await record('Native application quit leaves no tracked child processes',{remaining});
}catch(error){results.push({name:'fresh real CPU campaign',status:'FAIL',error:String(error),stack:error.stack});await p?.shot('cpu-failure').catch(()=>{});}
finally{await persist();await p?.eval('window.claimspanApi.quit();true').catch(()=>{});p?.close();home?.close();await wait(500);child?.kill('SIGTERM');await xvfb?.stop();}
console.log(JSON.stringify({output,results}));if(results.some(r=>r.status!=='PASS'))process.exitCode=1;
