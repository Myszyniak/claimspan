import assert from 'node:assert/strict';
import test from 'node:test';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const require=createRequire(import.meta.url);
const {StorageService}=require('../dist-electron/electron/storage.js');
const {addMatrixNode}=require('../dist-electron/src/lib/evidenceMatrix.js');
const {validateEvidenceMatrix}=require('../dist-electron/electron/validation.js');
const {createSegment}=require('../dist-electron/src/lib/research.js');
if(process.argv[2]==='matrix-writer-child') {
  const [workspace,data,snapshot,hold]=process.argv.slice(3),storage=new StorageService(data);
  if(hold){const original=fs.readFile;fs.readFile=async(...args)=>{const result=await original(...args);if(String(args[0]).endsWith(path.basename(snapshot))){process.send({locked:true});await new Promise(()=>{});}return result;};await storage.saveEvidenceMatrix(workspace,JSON.parse(await original(snapshot,'utf8')));}
  else {const matrix=JSON.parse(await fs.readFile(snapshot,'utf8'));process.send({ready:true});await new Promise(r=>process.once('message',r));try{await storage.saveEvidenceMatrix(workspace,matrix);process.send({accepted:true});}catch(error){process.send({accepted:false,error:String(error)});}}
  process.exit(0);
}
if(process.argv[2]==='matrix-asset-child') {
  const [workspace,data,matrixId,source,fault]=process.argv.slice(3),storage=new StorageService(data),rename=fs.rename;
  fs.rename=async(from,to)=>{await rename(from,to);const target=String(to),hit=fault==='journal'?target.endsWith('.assets-pending'):fault==='copy'?target.includes('matrix-attachments')&&!target.endsWith('.partial'):target.endsWith(matrixId+'.json');if(hit){process.send({barrier:fault});await new Promise(()=>{});}};
  await storage.addMatrixAttachments(workspace,matrixId,[{path:source,x:0,y:0}],'managed');process.exit(0);
}
if(process.argv[2]==='matrix-delete-child') {
  const [workspace,data,matrixId]=process.argv.slice(3),storage=new StorageService(data),remove=fs.rm;
  fs.rm=async(target,...args)=>{await remove(target,...args);if(String(target).endsWith(matrixId+'.json')){process.send({deleted:true});await new Promise(()=>{});}};
  await storage.deleteEvidenceMatrix(workspace,matrixId);process.exit(0);
}
async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-matrix-regression-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const workspace=path.join(root,'workspace'),storage=new StorageService(path.join(root,'data'));
  await storage.initializeWorkspace(workspace);
  const {matrix}=await storage.createEvidenceMatrix(workspace,'Concurrent evidence','');
  const file=path.join(workspace,'.claimspan','matrices',matrix.id+'.json'),source=path.join(root,'original.txt');
  await fs.writeFile(source,'Irreplaceable evidence Ω');
  return{root,workspace,storage,matrix,file,source};
}
const persisted=async v=>JSON.parse(await fs.readFile(v.file,'utf8'));
async function sourceProject(t) {
  const v=await fixture(t),project=await v.storage.createProject(v.workspace,'Source project','');
  const {segment,lane}=createSegment({segments:[],lanes:[],start:1,end:2,transcript:'Original evidence'});
  await v.storage.saveProject({...project,lanes:[lane]});
  await v.storage.saveSegment(project.path,{...segment,title:'Original title'},'Original notes');
  await v.storage.saveEvidenceMatrix(v.workspace,{...v.matrix,scope:{kind:'workspace',projectIds:[],includeFutureProjects:true}});
  return {...v,project,segment};
}
test('REM-027 Matrix source snapshots wait for the complete canonical project revision',async t=>{
  const v=await sourceProject(t),rename=fs.rename;let entered,release,mutation,loaded;
  const holding=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
  fs.rename=async(from,to)=>{if(String(to)===path.join(v.project.path,'segments',v.segment.id,'notes.md'))await gate;await rename(from,to);if(String(to)===path.join(v.project.path,'segments',v.segment.id,'segment.json'))entered();};
  try {
    mutation=v.storage.saveSegment(v.project.path,{...v.segment,title:'New committed title'},'New committed notes');await holding;
    let settled=false;loaded=v.storage.loadEvidenceMatrix(v.workspace,v.matrix.id).then(value=>{settled=true;return value;});
    await new Promise(r=>setTimeout(r,150));const readBeforeCommit=settled;
    release();await mutation;const snapshot=(await loaded).projects[0];
    assert.equal(readBeforeCommit,false,'Matrix must not expose an in-flight multi-document revision');
    assert.equal(snapshot.available,true);assert.equal(snapshot.segments[0].title,'New committed title');assert.equal(snapshot.notes[v.segment.id],'New committed notes');
  } finally {release();await Promise.allSettled([mutation,loaded].filter(Boolean));fs.rename=rename;}
});
test('REM-027 Matrix reopening recovers a partially committed project before reading evidence',async t=>{
  const v=await sourceProject(t),rename=fs.rename;
  fs.rename=async(from,to)=>{if(String(to)===path.join(v.project.path,'segments',v.segment.id,'notes.md'))throw Object.assign(new Error('Injected interrupted notes commit'),{code:'EIO'});return rename(from,to);};
  try {await assert.rejects(v.storage.saveSegment(v.project.path,{...v.segment,title:'Recovered title'},'Recovered notes'),/interrupted notes/);}finally{fs.rename=rename;}
  assert.equal((await fs.readdir(path.join(v.project.path,'.pending'))).length,1);
  const snapshot=(await v.storage.loadEvidenceMatrix(v.workspace,v.matrix.id)).projects[0];
  assert.equal(snapshot.available,true);assert.equal(snapshot.segments[0].title,'Recovered title');assert.equal(snapshot.notes[v.segment.id],'Recovered notes');
  assert.deepEqual(await fs.readdir(path.join(v.project.path,'.pending')),[]);
});
test('REM-027 Matrix source metadata is reread under the same project lease as its evidence',async t=>{
  const v=await sourceProject(t),list=v.storage.listProjects.bind(v.storage);let renamed;
  v.storage.listProjects=async workspace=>{const stale=await list(workspace);renamed=await v.storage.saveProject({...v.project,name:'Current project name',description:'Current description'});return stale;};
  const bundle=await v.storage.loadEvidenceMatrix(v.workspace,v.matrix.id),snapshot=bundle.projects[0];
  assert.equal(snapshot.available,true);assert.equal(snapshot.project.name,renamed.name);assert.equal(snapshot.project.description,renamed.description);assert.equal(snapshot.project.updatedAt,renamed.updatedAt);
  assert.equal(bundle.matrix.projects[0].name,renamed.name);assert.equal(bundle.matrix.projects[0].snapshotUpdatedAt,renamed.updatedAt);
});
test('DI-001 stale save cannot discard an accepted attachment import',async t=>{
  const v=await fixture(t),imported=await v.storage.addMatrixAttachments(v.workspace,v.matrix.id,[{path:v.source,x:1,y:2}],'managed');
  await assert.rejects(v.storage.saveEvidenceMatrix(v.workspace,{...v.matrix,description:'Stale draft'}),/revision|conflict|stale/i);
  const disk=await persisted(v);assert.deepEqual(disk.nodes,imported.matrix.nodes);assert.deepEqual(disk.attachments,imported.matrix.attachments);
  assert.equal(await fs.readFile(await v.storage.getMatrixAttachmentPath(v.workspace,v.matrix.id,disk.attachments[0].id),'utf8'),'Irreplaceable evidence Ω');
});
test('DI-001 concurrent snapshots have exactly one accepted revision, never silent last-writer wins',async t=>{
  const v=await fixture(t),drafts=Array.from({length:12},(_,i)=>addMatrixNode(v.matrix,{kind:'note',title:`Unique ${i}`,text:`Evidence ${i}`}));
  const results=await Promise.allSettled(drafts.map(d=>v.storage.saveEvidenceMatrix(v.workspace,d)));
  const accepted=results.flatMap((r,i)=>r.status==='fulfilled'?[i]:[]);assert.equal(accepted.length,1);
  for(const r of results)if(r.status==='rejected')assert.match(String(r.reason),/revision|conflict|stale/i);
  assert.deepEqual((await persisted(v)).nodes,JSON.parse(JSON.stringify(drafts[accepted[0]].nodes)));
});
test('DI-001 deletion is final against a save already waiting with an old snapshot',async t=>{
  const v=await fixture(t),original=fs.readFile;let unblock,entered;
  const blocked=new Promise(r=>entered=r),release=new Promise(r=>unblock=r);let once=true;
  fs.readFile=async(...args)=>{const result=await original(...args);if(once&&String(args[0])===v.file){once=false;entered();await release;}return result;};
  try {
    const save=v.storage.saveEvidenceMatrix(v.workspace,{...v.matrix,description:'Delayed save'});await blocked;
    const deletion=v.storage.deleteEvidenceMatrix(v.workspace,v.matrix.id);
    await new Promise(r=>setTimeout(r,75));unblock();await Promise.allSettled([save,deletion]);
    await assert.rejects(fs.access(v.file),{code:'ENOENT'});
    await assert.rejects(v.storage.saveEvidenceMatrix(v.workspace,v.matrix),/not found|deleted/i);
  } finally {unblock();fs.readFile=original;}
});
test('DI-001 removed attachment cannot reappear from a stale canvas snapshot',async t=>{
  const v=await fixture(t),before=await v.storage.addMatrixAttachments(v.workspace,v.matrix.id,[{path:v.source,x:0,y:0}],'managed');
  await v.storage.removeMatrixAttachment(v.workspace,v.matrix.id,before.matrix.attachments[0].id);
  await assert.rejects(v.storage.saveEvidenceMatrix(v.workspace,before.matrix),/revision|conflict|stale/i);
  const disk=await persisted(v);assert.equal(disk.nodes.length,0);assert.equal(disk.attachments.length,0);
  assert.equal(await fs.readFile(v.source,'utf8'),'Irreplaceable evidence Ω');
});
test('DI-001 legacy documents migrate once and invalid revision tokens are rejected',async t=>{
  const v=await fixture(t);delete v.matrix.revision;await fs.writeFile(v.file,JSON.stringify(v.matrix));
  const first=await v.storage.loadEvidenceMatrix(v.workspace,v.matrix.id);
  const saved=await v.storage.saveEvidenceMatrix(v.workspace,{...first.matrix,description:'Migrated'});
  assert.equal(saved.matrix.revision,1);
  await assert.rejects(v.storage.saveEvidenceMatrix(v.workspace,v.matrix),/revision|conflict|stale/i);
  for(const revision of [-1,1.5,'1',Number.MAX_SAFE_INTEGER])assert.throws(()=>validateEvidenceMatrix({...saved.matrix,revision}),/revision/i);
});
test('DI-001 successful sequential edits and attachment relocation advance the same revision',async t=>{
  const v=await fixture(t);let matrix=v.matrix;
  for(let i=0;i<4;i++){matrix=(await v.storage.saveEvidenceMatrix(v.workspace,addMatrixNode(matrix,{kind:'note',title:`Note ${i}`,text:'kept'}))).matrix;assert.equal(matrix.revision,i+1);}
  matrix=(await v.storage.addMatrixAttachments(v.workspace,matrix.id,[{path:v.source,x:0,y:0}],'managed')).matrix;assert.equal(matrix.revision,5);
  matrix=(await v.storage.relocateMatrixAttachment(v.workspace,matrix.id,matrix.attachments[0].id,v.source)).matrix;assert.equal(matrix.revision,6);
  assert.equal((await persisted(v)).nodes.length,5);
});
test('DI-001 separate OS processes cannot both accept a stale snapshot',async t=>{
  const v=await fixture(t),children=[];
  const launch=async i=>{
    const snapshot=path.join(v.root,`snapshot-${i}.json`);await fs.writeFile(snapshot,JSON.stringify({...v.matrix,description:`Writer ${i}`}));
    const child=fork(fileURLToPath(import.meta.url),['matrix-writer-child',v.workspace,path.join(v.root,'data'),snapshot],{stdio:['ignore','ignore','pipe','ipc']});children.push(child);
    await new Promise((resolve,reject)=>{child.once('message',resolve);child.once('error',reject);child.once('exit',code=>reject(new Error(`Child exited early: ${code}`)));});return child;
  };
  t.after(async()=>{for(const child of children)if(child.exitCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill('SIGKILL');await exited;}});
  await Promise.all([0,1,2,3].map(launch));
  const results=await Promise.all(children.map(child=>new Promise(resolve=>{child.once('message',resolve);child.send('save');})));
  assert.equal(results.filter(r=>r.accepted).length,1);for(const r of results)if(!r.accepted)assert.match(r.error,/revision|conflict|stale/i);
  assert.equal((await persisted(v)).revision,1);
});
test('DI-001 the OS releases a writer lease after an actual process crash',async t=>{
  const v=await fixture(t);const snapshot=path.join(v.root,path.basename(v.file));await fs.writeFile(snapshot,JSON.stringify(v.matrix));
  const child=fork(fileURLToPath(import.meta.url),['matrix-writer-child',v.workspace,path.join(v.root,'data'),snapshot,'hold'],{stdio:['ignore','ignore','pipe','ipc']});
  let stderr='';child.stderr.on('data',v=>stderr+=v);
  try{await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Lease barrier not reached: '+stderr)),10000);child.once('message',()=>{clearTimeout(timer);resolve();});child.once('exit',code=>{clearTimeout(timer);reject(new Error(`Early exit ${code}: ${stderr}`));});});}
  finally{if(child.exitCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill('SIGKILL');await exited;}}
  const saved=await v.storage.saveEvidenceMatrix(v.workspace,{...v.matrix,description:'Retry after crash'});assert.equal(saved.matrix.description,'Retry after crash');assert.equal(saved.matrix.revision,1);
});
test('REM-009 cleanup failure never deletes an already committed replacement attachment',async t=>{
  const v=await fixture(t),bundle=await v.storage.addMatrixAttachments(v.workspace,v.matrix.id,[{path:v.source,x:0,y:0}],'managed');
  const id=bundle.matrix.attachments[0].id,old=await v.storage.getMatrixAttachmentPath(v.workspace,v.matrix.id,id),original=fs.rm;
  fs.rm=async(target,...args)=>{if(String(target)===old)throw Object.assign(new Error('Injected old-file cleanup failure'),{code:'EBUSY'});return original(target,...args);};
  try{await assert.rejects(v.storage.relocateMatrixAttachment(v.workspace,v.matrix.id,id,v.source),/cleanup/);}finally{fs.rm=original;}
  const current=await v.storage.getMatrixAttachmentPath(v.workspace,v.matrix.id,id);assert.notEqual(current,old);assert.equal(await fs.readFile(current,'utf8'),'Irreplaceable evidence Ω');
  const reopened=await v.storage.loadEvidenceMatrix(v.workspace,v.matrix.id);assert.equal(reopened.matrix.attachments[0].missing,false);
  await assert.rejects(fs.access(old),{code:'ENOENT'});
});
test('DI-001 editor save queue serializes pending snapshots without rebasing another editor conflict',async t=>{
  const {MatrixSaveQueue}=require('../dist-electron/src/lib/matrixPersistence.js'),v=await fixture(t),queue=new MatrixSaveQueue(v.matrix,m=>v.storage.saveEvidenceMatrix(v.workspace,m));
  const drafts=Array.from({length:4},(_,i)=>({...v.matrix,description:`Edit ${i}`}));
  await Promise.all(drafts.map(m=>queue.save(m)));assert.equal((await persisted(v)).description,'Edit 3');assert.equal((await persisted(v)).revision,4);
  let latest=(await v.storage.loadEvidenceMatrix(v.workspace,v.matrix.id)).matrix;
  latest=(await v.storage.saveEvidenceMatrix(v.workspace,{...latest,description:'Another editor'})).matrix;
  await assert.rejects(queue.save({...latest,description:'Stale editor overwrite'}),/conflict/i);
  await assert.rejects(queue.save({...latest,description:'Automatic retry must not overwrite'}),/conflict/i);
  assert.equal((await persisted(v)).description,'Another editor');
});
test('DI-001 application flush waits for Matrix saves and propagates failures',async()=>{
  const {registerMatrixFlush,flushMatrixEdits}=require('../dist-electron/src/lib/matrixPersistence.js');let calls=0;
  const unregister=registerMatrixFlush(async()=>{await new Promise(r=>setTimeout(r,15));calls++;});
  try{await flushMatrixEdits();assert.equal(calls,1);}finally{unregister();}
  const failed=registerMatrixFlush(async()=>{throw new Error('Unsaved Matrix conflict');});
  try{await assert.rejects(flushMatrixEdits(),/Unsaved Matrix conflict/);}finally{failed();}
});
test('DI-001 flushing a clean editor still waits for an already queued duplicate acknowledgement',async t=>{
  const {MatrixSaveQueue}=require('../dist-electron/src/lib/matrixPersistence.js'),v=await fixture(t);
  let release,entered;const blocked=new Promise(r=>entered=r),barrier=new Promise(r=>release=r);let calls=0;
  const queue=new MatrixSaveQueue(v.matrix,async m=>{if(++calls===2){entered();await barrier;}return v.storage.saveEvidenceMatrix(v.workspace,m);});
  const first=queue.save({...v.matrix,description:'Accepted'}),duplicate=queue.save({...v.matrix,description:'Accepted'});await first;await blocked;
  try{let settled=false;const flush=queue.settled().then(()=>settled=true);await new Promise(r=>setTimeout(r,20));assert.equal(settled,false,'Clean dirty counter is not sufficient to close while a queued save remains');release();await flush;assert.equal(settled,true);}finally{release();await duplicate;}
});
for(const fault of ['journal','copy','commit'])test(`DI-001 crash after attachment ${fault} reclaims only journaled uncommitted copies`,async t=>{
  const v=await fixture(t),child=fork(fileURLToPath(import.meta.url),['matrix-asset-child',v.workspace,path.join(v.root,'data'),v.matrix.id,v.source,fault],{stdio:['ignore','ignore','pipe','ipc']});
  let stderr='';child.stderr.on('data',v=>stderr+=v);
  try{await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Asset barrier missing: '+stderr)),15000);child.once('message',()=>{clearTimeout(timer);resolve();});child.once('exit',code=>{clearTimeout(timer);reject(new Error(`Early exit ${code}: ${stderr}`));});});}
  finally{if(child.exitCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill('SIGKILL');await exited;}}
  const assetRoot=path.join(v.workspace,'.claimspan','matrix-attachments',v.matrix.id),unknown=path.join(assetRoot,'unregistered-user-file');await fs.mkdir(unknown,{recursive:true});await fs.writeFile(path.join(unknown,'keep.txt'),'Do not scan away unknown files');
  const reopened=await v.storage.loadEvidenceMatrix(v.workspace,v.matrix.id);assert.equal(reopened.matrix.attachments.length,fault==='commit'?1:0);assert.equal(reopened.matrix.nodes.length,fault==='commit'?1:0);
  assert.equal(await fs.readFile(path.join(unknown,'keep.txt'),'utf8'),'Do not scan away unknown files');await assert.rejects(fs.access(v.file+'.assets-pending'),{code:'ENOENT'});
  const folders=await fs.readdir(assetRoot);assert.equal(folders.length,fault==='commit'?2:1);
  if(fault==='commit')assert.equal(await fs.readFile(await v.storage.getMatrixAttachmentPath(v.workspace,v.matrix.id,reopened.matrix.attachments[0].id),'utf8'),'Irreplaceable evidence Ω');
  assert.equal(await fs.readFile(v.source,'utf8'),'Irreplaceable evidence Ω');
});
test('DI-001 malformed asset journal cannot perform even its first otherwise-valid deletion',async t=>{
  const v=await fixture(t),root=path.join(v.workspace,'.claimspan','matrix-attachments',v.matrix.id,'untouched');await fs.mkdir(root,{recursive:true});await fs.writeFile(path.join(root,'keep.txt'),'Protected');
  await fs.writeFile(v.file+'.assets-pending',JSON.stringify([{path:'untouched/keep.txt',directory:false},{path:'../../outside',directory:true}]));
  await assert.rejects(v.storage.loadEvidenceMatrix(v.workspace,v.matrix.id),/Unsafe Matrix asset recovery path/);
  assert.equal(await fs.readFile(path.join(root,'keep.txt'),'utf8'),'Protected');
});
test('workspace initialization stays independent during concurrent Matrix creation and load',async t=>{
  const v=await fixture(t);
  const created=await Promise.all(Array.from({length:32},(_,i)=>v.storage.createEvidenceMatrix(v.workspace,`Parallel ${i}`,'')));
  await Promise.all(created.map(b=>v.storage.loadEvidenceMatrix(v.workspace,b.matrix.id)));
  assert.equal((await v.storage.listEvidenceMatrices(v.workspace)).length,33);
});
test('DI-001 exhausted revision cannot commit an unreadable next document',async t=>{
  const v=await fixture(t),matrix={...v.matrix,revision:Number.MAX_SAFE_INTEGER-1};await fs.writeFile(v.file,JSON.stringify(matrix));
  const before=await fs.readFile(v.file,'utf8');await assert.rejects(v.storage.saveEvidenceMatrix(v.workspace,matrix),/revision/i);assert.equal(await fs.readFile(v.file,'utf8'),before);
});
test('DI-001 interrupted whole-Matrix deletion cannot leave registered managed copies behind',async t=>{
  const v=await fixture(t),imported=await v.storage.addMatrixAttachments(v.workspace,v.matrix.id,[{path:v.source,x:0,y:0}],'managed'),managed=await v.storage.getMatrixAttachmentPath(v.workspace,v.matrix.id,imported.matrix.attachments[0].id);
  const child=fork(fileURLToPath(import.meta.url),['matrix-delete-child',v.workspace,path.join(v.root,'data'),v.matrix.id],{stdio:['ignore','ignore','pipe','ipc']});let stderr='';child.stderr.on('data',v=>stderr+=v);
  try{await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Delete barrier missing: '+stderr)),10000);child.once('message',()=>{clearTimeout(timer);resolve();});child.once('exit',code=>{clearTimeout(timer);reject(new Error('Early exit '+code+': '+stderr));});});}
  finally{if(child.exitCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill('SIGKILL');await exited;}}
  await assert.rejects(v.storage.loadEvidenceMatrix(v.workspace,v.matrix.id),/not found/);await assert.rejects(fs.access(managed),{code:'ENOENT'});assert.equal(await fs.readFile(v.source,'utf8'),'Irreplaceable evidence Ω');
});
test('legacy Matrix without an attachment registry can still be explicitly deleted',async t=>{
  const v=await fixture(t);delete v.matrix.attachments;await fs.writeFile(v.file,JSON.stringify(v.matrix));
  await v.storage.deleteEvidenceMatrix(v.workspace,v.matrix.id);await assert.rejects(fs.access(v.file),{code:'ENOENT'});
});
test('relocating a legacy managed attachment without a path does not poison its recovery journal',async t=>{
  const v=await fixture(t),bundle=await v.storage.addMatrixAttachments(v.workspace,v.matrix.id,[{path:v.source,x:0,y:0}],'managed'),id=bundle.matrix.attachments[0].id;
  const old=await v.storage.getMatrixAttachmentPath(v.workspace,v.matrix.id,id);
  delete bundle.matrix.attachments[0].managedPath;bundle.matrix.attachments[0].missing=true;await fs.writeFile(v.file,JSON.stringify(bundle.matrix));
  const saved=await v.storage.relocateMatrixAttachment(v.workspace,v.matrix.id,id,v.source);assert.equal(saved.matrix.attachments[0].missing,false);
  assert.equal(await fs.readFile(await v.storage.getMatrixAttachmentPath(v.workspace,v.matrix.id,id),'utf8'),'Irreplaceable evidence Ω');
  assert.equal(await fs.readFile(old,'utf8'),'Irreplaceable evidence Ω','unregistered legacy file is preserved, not garbage-collected');
});
