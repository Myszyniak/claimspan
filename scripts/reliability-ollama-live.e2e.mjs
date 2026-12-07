// Opt-in live network/model integration. Requires a verified portable Ollama
// directory and a dedicated output directory; refuses an existing local server.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
const runtime=process.env.CLAIMSPAN_OLLAMA_RUNTIME,output=process.env.CLAIMSPAN_TEST_OUTPUT;
if(!runtime||!output)throw new Error('Set verified CLAIMSPAN_OLLAMA_RUNTIME and fresh CLAIMSPAN_TEST_OUTPUT');
const binary=path.join(runtime,process.platform==='win32'?'ollama.exe':'bin/ollama');await fs.access(binary);
const modelSeed=process.env.CLAIMSPAN_OLLAMA_MODEL_SEED;
await fs.mkdir(output,{recursive:false});
for(const folder of ['models','runtime-profile','bin','artifacts'])await fs.mkdir(path.join(output,folder));
const reserve=net.createServer();await new Promise((r,j)=>{reserve.once('error',j);reserve.listen(11434,'127.0.0.1',r)});await new Promise(r=>reserve.close(r));
const port=net.createServer();await new Promise(r=>port.listen(0,'127.0.0.1',r));process.env.CLAIMSPAN_TEST_CDP_PORT=String(port.address().port);await new Promise(r=>port.close(r));
const env={...process.env,OLLAMA_MODELS:path.join(output,'models'),OLLAMA_NO_CLOUD:'1',OLLAMA_CONTEXT_LENGTH:'2048',OLLAMA_MAX_LOADED_MODELS:'1',OLLAMA_NUM_PARALLEL:'1',OLLAMA_KEEP_ALIVE:'30s',CLAIMSPAN_TEST_MESSAGE_DIALOGS:JSON.stringify({'Download Qwen 3 4B?':[1,1,1]})};
if(modelSeed)env.OLLAMA_MODELS=modelSeed;
if(process.platform==='win32'){
 env.PATH=runtime+path.delimiter+env.PATH;
 // Child-only profile for the portable runtime's key; no global profile change.
 env.USERPROFILE=path.join(output,'runtime-profile');
 env.APPDATA=path.join(env.USERPROFILE,'AppData','Roaming');
 env.LOCALAPPDATA=path.join(env.USERPROFILE,'AppData','Local');
 await fs.mkdir(env.APPDATA,{recursive:true});await fs.mkdir(env.LOCALAPPDATA,{recursive:true});
}else{
 await fs.copyFile(path.join(import.meta.dirname,'reliability-ollama-wrapper.sh'),path.join(output,'bin/ollama'));await fs.chmod(path.join(output,'bin/ollama'),0o755);
 Object.assign(env,{PATH:path.join(output,'bin')+path.delimiter+env.PATH,CLAIMSPAN_OLLAMA_TEST_HOME:path.join(output,'runtime-profile'),CLAIMSPAN_OLLAMA_TEST_MODELS:env.OLLAMA_MODELS,CLAIMSPAN_OLLAMA_PID_FILE:path.join(output,'runtime.pid'),CLAIMSPAN_OLLAMA_USER_HOME:os.homedir()});
}
const {find,wait,artifacts}=await import('./reliability-ui-harness.mjs');
const child=spawn(process.execPath,[path.join(import.meta.dirname,'reliability-ui-harness.mjs'),'start'],{env,stdio:['ignore','pipe','pipe']});
for(const stream of [child.stdout,child.stderr])stream.on('data',c=>fs.appendFile(path.join(artifacts,'harness.log'),c).catch(()=>{}));
let p;const results=[],ownedRuntimePids=new Set();
async function record(name,detail){results.push({name,status:'PASS',detail});console.log(name);await persist();}
async function persist(){await fs.writeFile(path.join(artifacts,'results.json'),JSON.stringify({platform:process.platform,runtime,binary,results},null,2));}
async function runtimePid(){
 let pid;
 if(process.platform==='win32'){
  const command=`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq '${binary.replaceAll("'","''")}' -and $_.CommandLine -match '\\bserve\\b' } | Select-Object -ExpandProperty ProcessId`;
  const ids=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8'}).trim().split(/\s+/).filter(Boolean).map(Number);assert.equal(ids.length,1);pid=ids[0];
 }else pid=Number((await fs.readFile(path.join(output,'runtime.pid'),'utf8')).trim());
 assert.ok(Number.isInteger(pid)&&pid>1);ownedRuntimePids.add(pid);return pid;
}
async function terminateRuntime(){
 const pid=await runtimePid();
 if(process.platform==='win32')execFileSync('taskkill.exe',['/PID',String(pid),'/T','/F'],{stdio:'pipe'});
 else process.kill(-pid,'SIGKILL');
 await wait(700);
}
async function modelFiles(){
 const files=[];async function walk(dir){for(const e of await fs.readdir(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isDirectory())await walk(f);else files.push({path:path.relative(path.join(output,'models'),f),size:(await fs.stat(f)).size})}}
 await walk(path.join(output,'models'));return files;
}
async function install(){
 await p.until(`!document.querySelector('[title="Refresh Local AI status"]').disabled`,'status settled',30000);
 await p.eval('window.__liveJobs=[]');await p.text('Install',`document.querySelector('.local-ai-model:first-child')`);
}
try{
 p=await find(`!!document.querySelector('.expanded-text [data-word-index="10"]')`,60000);
 await p.click('[title="Settings"]');await p.until(`document.querySelector('.local-ai-state')?.textContent==='Ollama stopped'`,'portable runtime detected',30000);
 await p.text('Start runtime',`document.querySelector('.local-ai-manager')`);await p.until(`document.querySelector('.local-ai-state')?.textContent==='Ollama running'`,'real runtime started',30000);await runtimePid();
 const status=await p.eval('window.claimspanApi.getLocalAIStatus()');assert.equal(status.models.some(m=>m.installed),Boolean(modelSeed));await record('Portable runtime detected and started through real UI',status);
 const catalog=await p.eval(`window.claimspanApi.listAIModels('local-ai',{})`);await fs.writeFile(path.join(artifacts,'chat-model-catalog.json'),JSON.stringify(catalog,null,2));
 if(!modelSeed){
 await p.eval(`window.__liveJobs=[];window.claimspanApi.onJob(e=>{if(e.type==='runtime')window.__liveJobs.push(e)})`);
 await install();await p.until(`window.__liveJobs.some(e=>e.status==='progress'&&e.data?.completed>8*1024*1024)`,'real model bytes downloaded',180000);
 await p.physicalClick('[title="Cancel download"]');await p.until(`window.__liveJobs.some(e=>e.status==='cancelled')`,'download cancelled',30000);
 assert.ok(!(await p.eval('window.claimspanApi.getLocalAIStatus()')).models.some(m=>m.installed));await record('Cancellation after real downloaded bytes leaves model uninstalled',await modelFiles());
 await install();await p.until(`window.__liveJobs.some(e=>e.status==='progress'&&e.data?.completed>16*1024*1024)`,'resumed real bytes',180000);
 await terminateRuntime();await p.until(`window.__liveJobs.some(e=>e.status==='failed')`,'runtime death reported',30000);await record('Runtime termination interrupts real download with explicit failure',await modelFiles());
 await p.until(`!document.querySelector('[title="Refresh Local AI status"]').disabled`,'failure refresh');await p.physicalClick('[title="Refresh Local AI status"]');await p.until(`document.querySelector('.local-ai-state')?.textContent==='Ollama stopped'`,'stopped runtime');
 await p.text('Start runtime',`document.querySelector('.local-ai-manager')`);await p.until(`document.querySelector('.local-ai-state')?.textContent==='Ollama running'`,'runtime restarted',30000);await runtimePid();await install();
 const deadline=Date.now()+12*60_000;let nextLog=0;
 while(Date.now()<deadline){
  const events=await p.eval('window.__liveJobs');const failure=events.find(e=>e.status==='failed');if(failure)throw new Error(failure.message);
  if(events.some(e=>e.status==='complete'))break;
  if(Date.now()>nextLog){console.log(JSON.stringify({phase:'live model pull',last:events.at(-1)}));nextLog=Date.now()+30_000;}
  await wait(1000);
 }
 await p.until(`document.querySelector('.local-ai-model:first-child .local-ai-compat')?.textContent==='installed'`,'model installed',30000);
 const installed=await p.eval('window.claimspanApi.getLocalAIStatus()');assert.ok(installed.models.some(m=>m.id==='qwen3:4b'&&m.installed));await record('Interrupted model download resumes and verifies real model',await modelFiles());
 }else await record('Inference-only repeat uses prior campaign model bytes; download not retested',{modelSeed,catalog});
 await p.text('Close',`document.querySelector('.settings-modal')`);
 // Real DOM selection, then the existing create-segment prompt.
 const point=await p.eval(`(()=>{const w=document.querySelectorAll('.expanded-text [data-word-index]');const a=w[0].getBoundingClientRect(),b=w[5].getBoundingClientRect();return{x:a.left+a.width/2,y:a.top+a.height/2,end:b.left+b.width/2,ey:b.top+b.height/2}})()`);
 await p.mouse('mousePressed',point.x,point.y,{button:'left',buttons:1,clickCount:1});await p.mouse('mouseMoved',point.end,point.ey,{button:'left',buttons:1});await p.mouse('mouseReleased',point.end,point.ey,{button:'left',buttons:0,clickCount:1});
 await p.until(`!!document.querySelector('.transcript-selection-action')`,'segment prompt');await p.physicalClick('.transcript-selection-action');await p.until(`!!document.querySelector('.inspector')`,'segment created');await p.click('[aria-label="Expand Research Chat"]');
 await p.until(`!!document.querySelector('.research-provider-controls select')`,'chat provider');
 async function select(index,value){await p.eval(`(()=>{const e=document.querySelectorAll('.research-provider-controls select')[${index}];e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));})()`)}
 await select(0,'local-ai');await p.until(`document.querySelectorAll('.research-provider-controls select')[1]?.options.length>1`,'local catalog loaded',30000);
 const offered=await p.eval(`[...document.querySelectorAll('.research-provider-controls select')[1].options].map(o=>({value:o.value,text:o.textContent}))`);await fs.writeFile(path.join(artifacts,'chat-model-options.json'),JSON.stringify(offered,null,2));
 const chosen=offered.find(o=>/(^|\/)qwen3:4b$/.test(o.value));assert.ok(chosen,'Exact Qwen3 4B downloaded fixture must be offered');await select(1,chosen.value);
 await p.fill('.codex-composer textarea','Reply with a single short sentence containing EVIDENCE. /no_think');await p.until(`!document.querySelector('.codex-composer .button.primary').disabled`,'model configuration committed');await p.physicalClick('.codex-composer .button.primary');
 await p.until(`!!document.querySelector('.codex-messages .assistant.complete,.codex-messages .failed')`,'real Local AI answer or explicit failure',180000);
 assert.equal(await p.eval(`document.querySelector('.codex-panel .error-box')?.textContent||''`),'');
 const answer=await p.eval(`document.querySelector('.codex-messages .assistant.complete').innerText`);assert.match(answer,/evidence/i);
 const projectPath=await p.eval('window.claimspanApi.getWindowState().then(s=>s.projectPath)');const segment=(await fs.readdir(path.join(projectPath,'segments'))).find(n=>n.startsWith('SEG-'));
 const history=(await fs.readFile(path.join(projectPath,'segments',segment,'conversation/messages.jsonl'),'utf8')).trim().split(/\r?\n/).map(JSON.parse);
 assert.ok(history.some(m=>m.role==='assistant'&&m.status==='complete'&&m.provider==='local-ai'&&/evidence/i.test(m.content)));
 await record('Real Local AI chat inference is displayed and independently persisted',{answer,segment,history});await p.shot('live-local-ai-answer');
}catch(error){results.push({name:'live Local AI campaign',status:'FAIL',error:String(error),stack:error.stack});await p?.shot('live-local-ai-failure').catch(()=>{});}
finally{
 await persist();await p?.eval('window.claimspanApi.quit()').catch(()=>{});p?.close();await wait(500);child.kill('SIGTERM');
 // Kill only the exact portable runtime created and recorded by this campaign.
 try{await terminateRuntime()}catch(error){if(!String(error).includes('ESRCH'))await fs.writeFile(path.join(artifacts,'runtime-cleanup.txt'),String(error));}
 await fs.writeFile(path.join(artifacts,'owned-runtime-pids.json'),JSON.stringify([...ownedRuntimePids]));
}
console.log(JSON.stringify({output,results}));if(results.some(r=>r.status!=='PASS'))process.exitCode=1;
