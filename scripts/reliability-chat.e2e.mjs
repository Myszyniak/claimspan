// Real Electron configuration/history/IPC against a controlled local provider.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
const output=process.env.CLAIMSPAN_TEST_OUTPUT||await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-chat-ui-'));process.env.CLAIMSPAN_TEST_OUTPUT=output;
const port=net.createServer();await new Promise(r=>port.listen(0,'127.0.0.1',r));process.env.CLAIMSPAN_TEST_CDP_PORT=String(port.address().port);await new Promise(r=>port.close(r));
let messages=0;
const server=createServer((req,res)=>{res.setHeader('Content-Type','application/json');if(req.url==='/v1/models')res.end(JSON.stringify({data:[{id:'fixture-a'},{id:'fixture-b'}]}));else if(req.url==='/v1/chat/completions'){messages++;res.end(JSON.stringify({id:'reply-'+messages,choices:[{message:{content:'Controlled EVIDENCE answer'}}]}));}else if(req.url==='/api/version')res.end('{"version":"controlled"}');else if(req.url==='/api/tags')res.end('{"models":[]}');else{res.statusCode=404;res.end('{}')}});
await new Promise((r,j)=>{server.once('error',j);server.listen(11434,'127.0.0.1',r)});
const {find,wait,artifacts}=await import('./reliability-ui-harness.mjs');await fs.mkdir(artifacts,{recursive:true});
const child=spawn(process.execPath,[path.join(import.meta.dirname,'reliability-ui-harness.mjs'),'start'],{env:process.env,stdio:['ignore','pipe','pipe']});for(const stream of[child.stdout,child.stderr])stream.on('data',c=>fs.appendFile(path.join(artifacts,'harness.log'),c).catch(()=>{}));
let p;const results=[];
async function check(name,fn){try{results.push({name,status:'PASS',detail:await fn()})}catch(error){results.push({name,status:'FAIL',error:String(error),stack:error.stack});await p.shot('failure-'+results.length)}}
async function select(index,value){return p.eval(`(async()=>{const e=document.querySelectorAll('.research-provider-controls select')[${index}];e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));await Promise.resolve();return {disabled:document.querySelector('.codex-composer .button.primary')?.disabled,question:document.querySelector('.codex-composer textarea')?.value}})()`)}
try{
 p=await find(`!!document.querySelector('.expanded-text [data-word-index="10"]')`,60000);
 const point=await p.eval(`(()=>{const w=document.querySelectorAll('.expanded-text [data-word-index]'),a=w[0].getBoundingClientRect(),b=w[4].getBoundingClientRect();return{x:a.left+a.width/2,y:a.top+a.height/2,ex:b.left+b.width/2,ey:b.top+b.height/2}})()`);
 await p.mouse('mousePressed',point.x,point.y,{button:'left',buttons:1,clickCount:1});await p.mouse('mouseMoved',point.ex,point.ey,{button:'left',buttons:1});await p.mouse('mouseReleased',point.ex,point.ey,{button:'left',buttons:0,clickCount:1});await p.until(`!!document.querySelector('.transcript-selection-action')`,'segment prompt');await p.click('.transcript-selection-action');await p.until(`!!document.querySelector('[aria-label="Expand Research Chat"]')`,'chat action');await p.click('[aria-label="Expand Research Chat"]');
 await p.until(`!!document.querySelector('.research-provider-controls select')&&!document.querySelector('.research-provider-controls select').disabled`,'history ready');await select(0,'local-ai');await p.until(`!!document.querySelector('.codex-composer textarea')&&!document.querySelector('.research-provider-controls select').disabled`,'initial local provider');await p.fill('.codex-composer textarea','Retained pending question');
 await check('REM-018 Send is disabled during provider persistence; prompt is retained',async()=>{const state=await select(0,'openai-compatible');assert.equal(state.disabled,true);assert.equal(state.question,'Retained pending question');return state});
 await p.until(`!document.querySelector('.research-provider-controls select').disabled`,'provider committed');await select(0,'local-ai');
 await p.until(`document.querySelectorAll('.research-provider-controls select')[1]?.options.length===3&&!document.querySelector('.research-provider-controls select').disabled`,'local model catalog');
 await check('REM-018 Send is disabled during model persistence; prompt is retained',async()=>{const state=await select(1,'fixture-b');assert.equal(state.disabled,true);assert.equal(state.question,'Retained pending question');return state});
 await p.until(`!document.querySelector('.codex-composer .button.primary').disabled`,'configuration committed');
 await check('Send after configuration commits displays and durably stores exactly one reply',async()=>{
  await p.physicalClick('.codex-composer .button.primary');await p.until(`!!document.querySelector('.codex-messages .assistant.complete')`,'reply');assert.equal(messages,1);
  const projectPath=await p.eval('window.claimspanApi.getWindowState().then(s=>s.projectPath)');const list=(await fs.readFile(path.join(projectPath,'segments/SEG-0001/conversation/messages.jsonl'),'utf8')).trim().split(/\r?\n/).map(JSON.parse);assert.equal(list.filter(m=>m.role==='user').length,1);assert.equal(list.filter(m=>m.role==='assistant').length,1);assert.equal(list.at(-1).model,'fixture-b');return{messages:list};
 });
}catch(error){results.push({name:'chat setup',status:'FAIL',error:String(error),stack:error.stack})}
finally{await fs.writeFile(path.join(artifacts,'results.json'),JSON.stringify({platform:process.platform,mode:'Controlled local provider, real UI and IPC',results},null,2));await p?.eval('window.claimspanApi.quit()').catch(()=>{});p?.close();await wait(500);child.kill('SIGTERM');server.closeAllConnections();await new Promise(r=>server.close(r));}
console.log(JSON.stringify({output,results}));if(results.some(r=>r.status!=='PASS'))process.exitCode=1;
