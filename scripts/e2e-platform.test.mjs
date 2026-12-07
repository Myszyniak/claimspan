import assert from 'node:assert/strict';
import test from 'node:test';
import {spawn} from 'node:child_process';
import {startXvfb,processTree,selectWindowsProcessTree} from './e2e-platform.mjs';

const linux={skip:process.platform!=='linux'};
test('Xvfb concurrent harnesses own distinct ready displays and reject an occupied explicit display',linux,async()=>{
 const instances=[];
 try {
  await Promise.all(Array.from({length:4},async()=>instances.push(await startXvfb())));
  assert.equal(new Set(instances.map(value=>value.display)).size,4);
  for(const value of instances){assert.equal(value.process.exitCode,null);assert.equal(value.process.signalCode,null);}
  const duplicate=spawn('Xvfb',[instances[0].display,'-screen','0','1600x1000x24','-nolisten','tcp'],{stdio:['ignore','ignore','pipe']});let stderr='';duplicate.stderr.on('data',value=>stderr+=value);
  const code=await new Promise((resolve,reject)=>{duplicate.once('exit',resolve);duplicate.once('error',reject);});
  assert.notEqual(code,0);assert.match(stderr,/already active|already running|Cannot establish|listening sockets/i);
  assert.equal(instances[0].process.exitCode,null,'failed duplicate must not terminate the actual display owner');
 } finally {await Promise.all(instances.map(value=>value.stop()));}
});
test('Xvfb startup rejects an early server exit instead of starting an app on a guessed display',linux,async()=>{
 await assert.rejects(startXvfb({screen:'not-a-screen',timeoutMs:3000}),/exited before readiness/);
});
test('Xvfb startup reports a missing executable without an unhandled child error',async()=>{
 await assert.rejects(startXvfb({executable:'claimspan-nonexistent-xvfb-fixture',timeoutMs:3000}),/could not start/);
});

const birth=second=>`2026-11-30T17:00:${String(second).padStart(2,'0')}.1234567Z`;
const row=(pid,ppid,second,comm='node.exe')=>({pid,ppid,birth:birth(second),comm});
test('Windows ownership rejects stale parent ancestry and preserves equal-birth legitimate children',()=>{
 const rows=[row(588,1,10),row(600,588,1,'csrss.exe'),row(676,588,2,'wininit.exe'),row(700,588,10),row(701,700,11)];
 assert.deepEqual(selectWindowsProcessTree(rows,588,birth(10)).map(x=>x.pid),[588,700,701]);
 assert.deepEqual(selectWindowsProcessTree(rows.slice(1),588,undefined),[],'absent untracked root cannot adopt old descendants');
});
test('Windows ownership retains actual orphans and their new children but excludes same-name PID reuse',()=>{
 const owned=new Map();selectWindowsProcessTree([row(10,1,10),row(11,10,11),row(12,10,12)],10,birth(10),owned);
 const rows=[row(10,1,20),row(11,10,21),row(12,10,12),row(13,12,22),row(14,11,22)];
 assert.deepEqual(selectWindowsProcessTree(rows,10,birth(10),owned,false).map(x=>x.pid),[12,13]);
 assert.deepEqual(selectWindowsProcessTree([row(10,1,20),row(11,10,21)],10,birth(10),owned).map(x=>x.pid),[]);
});
test('Windows missing process birth fails measurement rather than passing empty cleanup',()=>{
 assert.throws(()=>selectWindowsProcessTree([{...row(10,1,10),birth:null}],10,birth(10)),/Unmeasurable.*root/);
 assert.throws(()=>selectWindowsProcessTree([row(10,1,10),{...row(11,10,11),birth:null}],10,birth(10)),/Unmeasurable.*child/);
 const owned=new Map();selectWindowsProcessTree([row(10,1,10),row(11,10,11)],10,birth(10),owned);
 assert.throws(()=>selectWindowsProcessTree([{...row(11,10,11),birth:null}],10,birth(10),owned,false),/Unmeasurable.*tracked/);
});
test('Actual owned child is retained after parent exit and cleanup reaches zero only after child exits',async()=>{
 const parent=spawn(process.execPath,['-e',`const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});c.unref();console.log(c.pid);setInterval(()=>{},1000)`],{stdio:['ignore','pipe','pipe']});
 let descendant;
 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 try {
  descendant=await new Promise((resolve,reject)=>{let text='';const timer=setTimeout(()=>reject(new Error('Child PID timeout')),10000);parent.stdout.on('data',chunk=>{text+=chunk;if(text.includes('\n')){clearTimeout(timer);resolve(Number(text.trim()));}});parent.once('error',reject);});
  assert.ok(Number.isInteger(descendant)&&descendant>0);
  let rows=await processTree(parent);assert.ok(rows.some(x=>x.pid===parent.pid));assert.ok(rows.some(x=>x.pid===descendant));
  if(process.platform==='win32')assert.ok(rows.every(x=>/^\d{4}-.*\.\d{7}Z$/.test(x.birth)),'actual CIM creation identity must remain normalized and lossless');
  const exited=new Promise(resolve=>parent.once('exit',resolve));parent.kill('SIGTERM');await exited;
  rows=await processTree(parent);assert.ok(rows.some(x=>x.pid===descendant),'tracked orphan must remain visible after parent exits');
  process.kill(descendant,'SIGTERM');
  const deadline=Date.now()+10000;
  do{await wait(100);rows=await processTree(parent);}while(rows.length&&Date.now()<deadline);
  assert.deepEqual(rows,[],'zero-owned-process assertion stays strict');
  descendant=undefined;
  if(process.platform==='win32')await assert.rejects(processTree({pid:2147483000,exitCode:null,signalCode:null}),/Live Windows root missing/);
 } finally {if(parent.exitCode===null&&parent.signalCode===null)parent.kill('SIGTERM');if(descendant&&await processTree(parent).then(rows=>rows.some(row=>row.pid===descendant),()=>false))try{process.kill(descendant,'SIGTERM');}catch{}}
});
