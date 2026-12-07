// Real Electron UI / IPC / native HTTP with controlled local Ollama responses.
// No actual model bytes or real service are changed; native confirmations use the
// existing unpackaged-only E2E dialog plan. Refuses to replace a listening service.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const output=process.env.CLAIMSPAN_TEST_OUTPUT||await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-local-ai-ui-'));
process.env.CLAIMSPAN_TEST_OUTPUT=output;
process.env.CLAIMSPAN_TEST_MESSAGE_DIALOGS=JSON.stringify({'Download Qwen 3 4B?':[1,1,1],'Delete Qwen 3 4B?':[1]});
const portServer=net.createServer();await new Promise(r=>portServer.listen(0,'127.0.0.1',r));process.env.CLAIMSPAN_TEST_CDP_PORT=String(portServer.address().port);await new Promise(r=>portServer.close(r));
let mode='cancel',installed=false,pulls=0,closed=0,stallClosed=0;const requests=[];
const server=createServer((request,response)=>{
  requests.push({url:request.url,method:request.method});
  if(request.url==='/api/version'){if(mode==='stall'){response.on('close',()=>stallClosed++);response.write('{"version":');}else response.end('{"version":"controlled-loopback-fixture"}');}
  else if(request.url==='/api/tags')response.end(JSON.stringify({models:installed?[{name:'qwen3:4b',size:1234}]:[]}));
  else if(request.url==='/api/pull'){pulls++;response.on('close',()=>closed++);if(mode==='invalid'){response.write('{"error":"Controlled download failure"}\n');return;}response.write('{"status":"下载模型 Δ","total":100,"completed":10}\n');if(mode==='success'){installed=true;response.end('{"status":"success"}\n');}}
  else if(request.url==='/api/delete'){installed=false;response.end('{}');}
  else if(request.url==='/v1/models')response.end('{"object":"list","data":[]}');
  else {response.writeHead(404);response.end('{}');}
});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(11434,'127.0.0.1',resolve);});
const {find,wait,artifacts}=await import('./reliability-ui-harness.mjs');await fs.mkdir(artifacts,{recursive:true});
const child=spawn(process.execPath,[path.join(import.meta.dirname,'reliability-ui-harness.mjs'),'start'],{env:process.env,stdio:['ignore','pipe','pipe']});
for(const stream of[child.stdout,child.stderr])stream.on('data',c=>{fs.appendFile(path.join(artifacts,'harness.log'),c).catch(()=>{});process.stdout.write(c);});
let p;const results=[];
try{
  p=await find(`document.querySelector('.expanded-text [data-word-index="10"]')!==null`,60000);
  await p.click('[title="Settings"]');await p.until(`document.querySelector('.local-ai-state')?.textContent==='Ollama running'`,'local runtime status',20000);
  await p.eval(`window.__localJobs=[];window.__stopLocalJobs=window.claimspanApi.onJob(e=>{if(e.type==='runtime')window.__localJobs.push(e)})`);
  const first='.local-ai-model:first-child';await p.text('Install',`document.querySelector(${JSON.stringify(first)})`);
  await p.until(`document.querySelector('.local-ai-progress')?.textContent.includes('下载模型 Δ')`,'Unicode progress');
  await p.physicalClick('[title="Cancel download"]');await p.until(`!document.querySelector('.local-ai-progress')`,'cancel closes progress');
  await p.until(`window.__localJobs.some(e=>e.status==='cancelled')`,'cancel terminal');await wait(100);assert.equal(closed,1);assert.equal(installed,false);
  results.push({name:'Cancel in real Electron UI closes response stream',status:'PASS'});
  mode='success';await p.text('Install',`document.querySelector(${JSON.stringify(first)})`);await p.until(`document.querySelector('.local-ai-model:first-child .local-ai-compat')?.textContent==='installed'`,'retry installed',20000);
  assert.equal(pulls,2);assert.equal(installed,true);results.push({name:'Immediate retry reaches one installed terminal state',status:'PASS'});
  await p.physicalClick('.local-ai-model:first-child [title="Delete local model"]');await p.until(`document.querySelector('.local-ai-model:first-child .local-ai-compat')?.textContent!=='installed'`,'delete refresh');assert.equal(installed,false);
  results.push({name:'Delete consumes response and refreshes installed inventory',status:'PASS'});
  // Clearing the selected default after deletion triggers its own refresh. Wait
  // for it to finish before pressing a disabled refresh button in the next step.
  await wait(200);await p.until(`!document.querySelector('[title="Refresh Local AI status"]').disabled`,'post-delete refresh finished',20000);
  mode='stall';await p.physicalClick('[title="Refresh Local AI status"]');await p.until(`document.querySelector('.local-ai-state')?.textContent!=='Ollama running'&&!document.querySelector('[title="Refresh Local AI status"]').disabled`,'stalled body deadline',20000);assert.ok(stallClosed>0);
  mode='success';await p.physicalClick('[title="Refresh Local AI status"]');await p.until(`document.querySelector('.local-ai-state')?.textContent==='Ollama running'`,'status retry',20000);results.push({name:'Status deadline ends stalled body; Refresh succeeds afterwards',status:'PASS'});
  mode='invalid';await p.text('Install',`document.querySelector(${JSON.stringify(first)})`);await p.until(`window.__localJobs.some(e=>e.status==='failed')`,'failed job');
  await p.until(`!document.querySelector('[title="Refresh Local AI status"]').disabled`,'failure refresh finished',20000);
  assert.ok(await p.eval(`document.querySelector('.local-ai-manager .error-box')?.textContent.includes('Controlled download failure')`),'Download failure must remain visible after automatic status refresh');
  results.push({name:'Failed download remains visible after inventory refresh',status:'PASS'});
  await p.shot('local-ai-after');
}catch(error){results.push({name:'Local AI campaign',status:'FAIL',error:String(error),stack:error.stack});await p?.shot('local-ai-failure').catch(()=>{});}
finally{
  const events=await p?.eval('window.__localJobs||[]').catch(()=>[]);await fs.writeFile(path.join(artifacts,'results.json'),JSON.stringify({platform:process.platform,mode:'Controlled loopback, not live Ollama; actual Electron UI/IPC',results,requests,events},null,2));
  await p?.eval('window.claimspanApi.quit()').catch(()=>{});p?.close();await wait(500);child.kill('SIGTERM');server.closeAllConnections();await new Promise(r=>server.close(r));
}
console.log(JSON.stringify({output,results}));if(results.some(r=>r.status!=='PASS'))process.exitCode=1;
