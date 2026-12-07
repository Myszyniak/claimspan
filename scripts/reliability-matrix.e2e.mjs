import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const output=process.env.CLAIMSPAN_TEST_OUTPUT||await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-matrix-ui-'));
process.env.CLAIMSPAN_TEST_OUTPUT=output;
process.env.CLAIMSPAN_TEST_MESSAGE_DIALOGS=JSON.stringify({'Changes could not be saved. The window remains open.':[0],'claimspan could not quit':[0],...JSON.parse(process.env.CLAIMSPAN_TEST_MESSAGE_DIALOGS||'{}')});
const port=net.createServer();await new Promise(r=>port.listen(0,'127.0.0.1',r));process.env.CLAIMSPAN_TEST_CDP_PORT=String(port.address().port);await new Promise(r=>port.close(r));
const {find,wait,artifacts}=await import('./reliability-ui-harness.mjs');
const child=spawn(process.execPath,[path.join(import.meta.dirname,'reliability-ui-harness.mjs'),'start'],{env:process.env,stdio:['ignore','pipe','pipe']});
await fs.mkdir(artifacts,{recursive:true});for(const stream of[child.stdout,child.stderr])stream.on('data',c=>fs.appendFile(path.join(artifacts,'harness.log'),c).catch(()=>{}));
const results=[];let p,workspace,matrixId;
async function check(name,fn){try{results.push({name,status:'PASS',detail:await fn()});}catch(error){results.push({name,status:'FAIL',error:String(error),stack:error.stack});await p?.shot('failure-'+results.length).catch(()=>{});}await fs.writeFile(path.join(artifacts,'results.json'),JSON.stringify({platform:process.platform,results},null,2));}
async function nativeName(name){await p.physicalClick('[aria-label="Matrix name"]');await p.key('a',{code:'KeyA',modifiers:2,windowsVirtualKeyCode:65});await p.call('Input.insertText',{text:name});}
const disk=()=>fs.readFile(path.join(workspace,'.claimspan','matrices',matrixId+'.json'),'utf8').then(JSON.parse);
async function diskUntil(predicate){for(let i=0;i<100;i++){const value=await disk();if(predicate(value))return value;await wait(100);}throw new Error('Expected canonical Matrix revision not persisted');}
try {
 p=await find(`!!document.querySelector('.expanded-text [data-word-index="10"]')`,60000);
 // Use the exact canonical capability granted by the native chooser (Windows
 // realpath can change drive/path case as well as slash direction).
 workspace=await p.eval(`window.claimspanApi.getPreferences().then(value=>value.workspacePath)`);
 await p.text('Evidence Matrix',`document.querySelector('.project-header')`);await p.until(`!!document.querySelector('.matrix-launcher-dialog')`,'launcher');await p.text('New Evidence Matrix',`document.querySelector('.matrix-launcher-dialog')`);await p.fill('.matrix-launcher-create input','Matrix persistence');await p.text('Create and open',`document.querySelector('.matrix-launcher-dialog')`);await p.until(`!!document.querySelector('.matrix-workspace')`,'Matrix');
 matrixId=(await p.eval(`window.claimspanApi.listEvidenceMatrices(${JSON.stringify(workspace)})`))[0].id;
 await check('DI-001 consecutive native edits, explicit save, autosave and Undo persist their latest revisions',async()=>{
  await nativeName('First saved edit');let first=await diskUntil(v=>v.name==='First saved edit');
  await nativeName('Second saved edit');await p.eval(`document.querySelector('.matrix-workspace').focus()`);await p.key('s',{code:'KeyS',modifiers:2,windowsVirtualKeyCode:83});await p.key('s',{code:'KeyS',modifiers:2,windowsVirtualKeyCode:83});
  let second=await diskUntil(v=>v.name==='Second saved edit');assert.ok(second.revision>first.revision);
  await p.text('Note');await p.until(`!!document.querySelector('.matrix-node.kind-note')`,'new note');await diskUntil(v=>v.nodes.length===1);
  await p.eval(`document.querySelector('.matrix-workspace').focus()`);await p.key('z',{code:'KeyZ',modifiers:2,windowsVirtualKeyCode:90});await diskUntil(v=>v.nodes.length===0);
  await p.key('y',{code:'KeyY',modifiers:2,windowsVirtualKeyCode:89});const final=await diskUntil(v=>v.nodes.length===1);assert.ok(final.revision>second.revision);return{first:first.revision,second:second.revision,final:final.revision};
 });
 await check('DI-001 importing a managed file flushes pending edits and survives subsequent editing',async()=>{
  await nativeName('Unsaved immediately before import');await p.text('Files');await p.until(`!!document.querySelector('.matrix-attachment-import-dialog')`,'import choice');await p.physicalClick('.matrix-attachment-import-dialog .button.primary');await p.until(`!document.querySelector('.matrix-attachment-import-dialog')`,'import complete',30000);
  const imported=await diskUntil(v=>v.attachments.length===1);assert.equal(imported.name,'Unsaved immediately before import');assert.equal(imported.nodes.length,2);
  await nativeName('Edit after imported evidence');const final=await diskUntil(v=>v.name==='Edit after imported evidence');assert.equal(final.attachments.length,1);assert.equal(final.nodes.length,2);
  const managed=path.join(workspace,'.claimspan','matrix-attachments',matrixId,final.attachments[0].managedPath);assert.equal(await fs.readFile(managed,'utf8'),await fs.readFile(path.join(output,'notes.md'),'utf8'));return{revision:final.revision,attachment:final.attachments[0].id};
 });
 await check('REM-016 Canvas export completion survives subsequent autosave acknowledgements',async()=>{
  await p.call('Page.bringToFront');
  await p.click('[aria-label^="Float Evidence Matrix"]');
  await p.until(`!!document.querySelector('.matrix-workspace.compact-controls')`,'compact Matrix');
  await p.physicalClick('[aria-label="Matrix tools"]');
  await p.text('Canvas screenshot');await p.text('Choose destination and export');
  await p.until(`document.body.innerText.includes('Canvas image exported')`,'export notification');
  if(await p.eval(`!!document.querySelector('.matrix-toolbar-menu[open]')`))await p.click('[aria-label="Matrix tools"]');
  const before=(await disk()).revision;
  await nativeName('Edited after successful export');const final=await diskUntil(v=>v.name==='Edited after successful export');
  await p.until(`document.querySelector('.matrix-title .eyebrow')?.textContent.endsWith(' · saved')`,'autosave acknowledged');
  assert.ok(final.revision>before);assert.match(await fs.readFile(path.join(output,'canvas.svg'),'utf8'),/<svg/);
  assert.match(await p.eval(`document.querySelector('.matrix-toolbar-status')?.textContent`),/Canvas image exported/);
  assert.ok(await p.eval(`(()=>{const n=document.querySelector('.matrix-operation-status');return n?.innerText.includes('Canvas image exported')&&n.getBoundingClientRect().width>0})()`),'Compact notifications must remain visible outside the closed tools menu');
  await p.physicalClick('[aria-label="Dismiss Matrix notification"]');assert.equal(await p.eval(`!!document.querySelector('.matrix-operation-status')`),false);
  return{revision:final.revision,exportBytes:(await fs.stat(path.join(output,'canvas.svg'))).size};
 });
 await check('DI-001 another editor conflict preserves both canonical evidence and local draft with explicit error',async()=>{
  await p.eval(`(async()=>{const b=await window.claimspanApi.loadEvidenceMatrix(${JSON.stringify(workspace)},${JSON.stringify(matrixId)});await window.claimspanApi.saveEvidenceMatrix(${JSON.stringify(workspace)},{...b.matrix,description:'Accepted other-editor evidence'});})()`);
  await nativeName('Conflicting local draft');await p.until(`document.querySelector('.matrix-save-error')?.innerText.includes('revision conflict')`,'visible conflict');
  assert.equal((await disk()).description,'Accepted other-editor evidence');assert.equal(await p.eval(`document.querySelector('[aria-label="Matrix name"]').value`),'Conflicting local draft');assert.ok(await p.eval(`Object.keys(localStorage).some(k=>k.startsWith('claimspan:matrix-draft:')&&localStorage[k].includes('Conflicting local draft'))`));await p.shot('conflict-preserved');
  for(const command of ['closeWindow','quit']){
   await p.eval(`window.__flushTransitions=[];window.__flushObserver=new MutationObserver(()=>window.__flushTransitions.push(document.body.inert));window.__flushObserver.observe(document.body,{attributes:true,attributeFilter:['inert']});void window.claimspanApi.${command}()`);
   await p.until(`window.__flushTransitions.includes(true)&&!document.body.inert`,'failed '+command+' resumes editor');await p.eval(`window.__flushObserver.disconnect()`);
   assert.equal(await p.eval(`document.querySelector('[aria-label="Matrix name"]').value`),'Conflicting local draft');assert.equal((await disk()).description,'Accepted other-editor evidence');
  }
  const clicked=p.text('Reload saved Matrix');await wait(150);await p.call('Page.handleJavaScriptDialog',{accept:true});await clicked;
  await p.until(`!document.querySelector('.matrix-save-error')`,'explicitly reloaded');assert.equal((await disk()).description,'Accepted other-editor evidence');return{conflictVisible:true,storedEvidencePreserved:true};
 });
 await check('DI-001 native window closure flushes a Matrix edit before the autosave debounce',async()=>{
  await nativeName('Immediate close retained');await p.eval(`void window.claimspanApi.closeWindow()`);const final=await diskUntil(v=>v.name==='Immediate close retained');assert.equal(final.attachments.length,1);return{revision:final.revision,name:final.name};
 });
} catch(error){results.push({name:'campaign setup',status:'BLOCKED',error:String(error),stack:error.stack});}
finally{await fs.writeFile(path.join(artifacts,'results.json'),JSON.stringify({platform:process.platform,results},null,2));p?.close();child.kill('SIGTERM');}
console.log(JSON.stringify({output,results}));if(results.some(r=>r.status!=='PASS'))process.exitCode=1;
