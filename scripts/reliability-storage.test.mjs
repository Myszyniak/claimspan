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
const {createSegment}=require('../dist-electron/src/lib/research.js');
const documents=require('../dist-electron/electron/documents.js');
const {emptyResearchWorkspace}=require('../dist-electron/src/lib/researchWorkspace.js');
const {projectQueue}=require('../dist-electron/electron/ownership.js');
const {parseSubtitle}=require('../dist-electron/electron/transcription.js');
const isWorker=['failed-transcript-child','project-process-child','history-crash-child'].includes(process.argv[2]);

if(process.argv[2]==='failed-transcript-child') {
  const [root,data]=process.argv.slice(3),storage=new StorageService(data),rename=fs.rename;
  const target=path.join(root,'transcript','transcript.json');
  fs.rename=async(from,to)=>{
    if(String(to)===target)throw Object.assign(new Error('Injected transcript write failure after journal commit'),{code:'EIO'});
    return rename(from,to);
  };
  try {
    await storage.saveTranscript(root,parseSubtitle('1\n00:00:00,000 --> 00:00:02,000\nNew pending transcript\n'));
    process.send({unexpectedSuccess:true});
  } catch(error) { process.send({error:String(error)}); }
  process.exit(0);
}

if(!isWorker) for(const initiallyPresent of [true,false]) test(`REM-032 accepted transcript deletion cannot be reversed by another profile's pending ${initiallyPresent?'update':'first save'}`,async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-transcript-delete-regression-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const storage=new StorageService(path.join(root,'profile-a')),workspace=path.join(root,'workspace');
  await storage.initializeWorkspace(workspace);
  const project=await storage.createProject(workspace,'Transcript deletion recovery','');
  if(initiallyPresent)await storage.saveTranscript(project.path,parseSubtitle('1\n00:00:00,000 --> 00:00:02,000\nOld transcript\n'));
  const child=fork(fileURLToPath(import.meta.url),['failed-transcript-child',project.path,path.join(root,'profile-b')],{stdio:['ignore','pipe','pipe','ipc']});
  let message,stderr='';child.on('message',value=>{message=value;});child.stderr.on('data',chunk=>{stderr+=chunk;});
  await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(new Error(stderr||`Child exited ${code}`)));});
  assert.match(message?.error??'',/Injected transcript write failure/);
  assert.equal((await fs.readdir(path.join(project.path,'.pending'))).filter(name=>name.endsWith('.json')).length,1);
  const accepted=await storage.deleteTranscript(project.path);
  const reopened=await storage.loadProject(project.path);
  assert.equal(reopened.transcript,null,'Recovery must not resurrect a transcript after acknowledged deletion');
  assert.equal(accepted,true,'A journaled first save is recovered before determining whether anything exists to delete');
  assert.deepEqual(await fs.readdir(path.join(project.path,'.pending')),[]);
  const recoveries=await fs.readdir(path.join(project.path,'.recovery'));
  const copies=await Promise.all(recoveries.filter(name=>name.startsWith('transcript-')).map(name=>fs.readFile(path.join(project.path,'.recovery',name),'utf8')));
  assert.ok(copies.some(text=>JSON.parse(text).chunks[0].text==='New pending transcript'),'Recovered content remains available in the deletion recovery copy');
});

if(process.argv[2]==='project-process-child') {
  const [root,data,segmentFile,mode]=process.argv.slice(3),storage=new StorageService(data);
  const segment=JSON.parse(await fs.readFile(segmentFile,'utf8'));
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  process.on('message',message=>{if(message==='release')release();});
  process.send({event:'started'});
  try {
    if(mode==='hold-lease') await projectQueue(root,async()=>{process.send({event:'holding'});await gate;});
    else if(mode==='read') await storage.loadProject(root);
    else if(mode==='recover') await documents.recoverDocuments(root);
    else if(mode==='lease') await projectQueue(root,async()=>{});
    else {
      if(mode==='paused-writer') {
        const rename=fs.rename;
        fs.rename=async(from,to)=>{
          if(String(to)===path.join(root,'segments',segment.id,'notes.md'))await gate;
          await rename(from,to);
          if(String(to)===path.join(root,'segments',segment.id,'segment.json'))process.send({event:'holding'});
        };
      }
      const label=mode==='paused-writer'?'A':'B';
      await storage.saveSegment(root,{...segment,title:`Title ${label}`},`Notes ${label}`);
    }
    process.send({event:'done',status:'fulfilled'});
  } catch(error) { process.send({event:'done',status:'rejected',error:String(error)}); }
  process.exit(0);
}

if(!isWorker) {
test('REM-019 workspace probes never reuse a delete-pending Windows filename',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-probe-regression-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const storage=new StorageService(path.join(root,'profile')),workspace=path.join(root,'workspace');
  const write=fs.writeFile,open=fs.open,unlink=fs.unlink,retired=new Set(),seen=[];
  const record=(file,flags)=>{
    const target=String(file);
    if(path.basename(target).startsWith('.write-test-')){
      if(retired.has(target))throw Object.assign(new Error('Windows delete-pending probe cannot be reopened'),{code:'EPERM'});
      seen.push({target,flags});
    }
  };
  fs.writeFile=async(file,...args)=>{
    record(file,args[1]?.flag);
    return write.call(fs,file,...args);
  };
  fs.open=async(file,flags,...args)=>{record(file,flags);return open.call(fs,file,flags,...args);};
  fs.unlink=async(file)=>{await unlink.call(fs,file);if(path.basename(String(file)).startsWith('.write-test-'))retired.add(String(file));};
  try{
    await storage.initializeWorkspace(workspace);
    await storage.initializeWorkspace(workspace);
    await Promise.all(Array.from({length:12},()=>storage.initializeWorkspace(workspace)));
    assert.equal(seen.length,14);assert.equal(new Set(seen.map(v=>v.target)).size,14);
    assert.ok(seen.every(v=>v.flags==='wx'),'Probe creation must not overwrite a preexisting file');
    assert.equal((await fs.readdir(path.join(workspace,'.claimspan'))).some(v=>v.startsWith('.write-test-')),false);
  }finally{fs.writeFile=write;fs.open=open;fs.unlink=unlink;}
});

test('REM-019 failed probe preserves ENOSPC and cleans only its owned temporary file',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-probe-full-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const storage=new StorageService(path.join(root,'profile')),workspace=path.join(root,'workspace');
  const open=fs.open;
  fs.open=async(file,...args)=>{
    const handle=await open.call(fs,file,...args);
    if(path.basename(String(file)).startsWith('.write-test-'))handle.writeFile=async()=>{throw Object.assign(new Error('Injected full probe volume'),{code:'ENOSPC'});};
    return handle;
  };
  try{await assert.rejects(storage.initializeWorkspace(workspace),{code:'ENOSPC'});}
  finally{fs.open=open;}
  assert.equal((await fs.readdir(path.join(workspace,'.claimspan'))).some(v=>v.startsWith('.write-test-')),false);
  await storage.initializeWorkspace(workspace);
});
}

if(process.argv[2]==='history-crash-child') {
  const [root,data,snapshotFile,fault]=process.argv.slice(3);
  const rename=fs.rename;
  fs.rename=async(from,to)=>{
    await rename(from,to);
    const isMove=path.basename(String(from))==='SEG-0002' && path.basename(path.dirname(String(from)))==='segments';
    const isRestore=path.basename(String(to))==='SEG-0002' && path.basename(path.dirname(String(to)))==='segments';
    const isJournal=String(to).endsWith('.json') && path.basename(path.dirname(String(to)))==='.pending';
    const isDocument=path.basename(String(to))==='project.json';
    if(fault==='move'&&isMove || fault==='restore'&&isRestore || fault==='journal'&&isJournal || fault==='document'&&isDocument) {
      process.send({from,to});await new Promise(()=>{});
    }
  };
  if (fault==='delete') {
    fs.rename=async(from,to)=>{await rename(from,to);if(path.basename(String(from))==='SEG-0002' && path.basename(path.dirname(String(from)))==='segments'){process.send({from,to});await new Promise(()=>{});}};
    await new StorageService(data).trashSegment(root,'SEG-0002');
  } else await new StorageService(data).restoreProjectHistory(root,JSON.parse(await fs.readFile(snapshotFile,'utf8')));
  process.exit(0);
}

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-storage-regression-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const workspace=path.join(root,'workspace'),data=path.join(root,'data'),storage=new StorageService(data);
  await storage.initializeWorkspace(workspace);
  const project=await storage.createProject(workspace,'History Δ 海洋','');
  const first=createSegment({segments:[],lanes:[],start:1,end:10,transcript:'First evidence'});
  project.lanes=[first.lane];await storage.saveProject(project);await storage.saveSegment(project.path,first.segment,'First notes');
  const before=await storage.loadProject(project.path);
  const second=createSegment({segments:[first.segment],lanes:project.lanes,start:12,end:15,transcript:'Second evidence'});
  await storage.saveSegment(project.path,second.segment,'Second irreplaceable notes');
  await fs.writeFile(path.join(project.path,'segments',second.segment.id,'sources','original.dat'),'untouched evidence bytes');
  await fs.writeFile(path.join(project.path,'segments',second.segment.id,'conversation','messages.jsonl'),'canonical preserved conversation\n');
  await storage.saveLinks(project.path,[{id:'history-link',from:first.segment.id,to:second.segment.id,type:'supports',notes:'linked',createdAt:new Date().toISOString()}]);
  const after=await storage.loadProject(project.path);
  const snapshot=b=>({project:b.project,segments:b.segments,notes:b.notes,links:b.links});
  return{root,workspace,data,storage,project,before:snapshot(before),after:snapshot(after)};
}

async function crashHistory(value,snapshot,fault) {
  const snapshotFile=path.join(value.root,`${fault}.json`);await fs.writeFile(snapshotFile,JSON.stringify(snapshot));
  const child=fork(fileURLToPath(import.meta.url),['history-crash-child',value.project.path,value.data,snapshotFile,fault],{stdio:['ignore','pipe','pipe','ipc']});
  let stderr='';child.stderr.on('data',v=>stderr+=v);
  try {
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error(`Fault point ${fault} not reached: ${stderr}`)),15000);child.once('message',v=>{clearTimeout(timer);if(typeof v?.to!=='string'||!v.to.startsWith(value.project.path+path.sep))reject(new Error(`Crash barrier belongs to another fixture: ${JSON.stringify(v)}; expected ${value.project.path}`));else resolve(v);});child.once('exit',code=>{clearTimeout(timer);reject(new Error(`Child exited ${code}: ${stderr}`));});child.once('error',reject);});
  } finally { const exited=new Promise(r=>child.once('exit',r));if(child.exitCode===null){child.kill('SIGKILL');await exited;} }
  return new StorageService(value.data).loadProject(value.project.path);
}

async function projectChild(t,value,mode,root=value.project.path) {
  const segmentFile=path.join(value.root,'process-segment.json');
  await fs.writeFile(segmentFile,JSON.stringify(value.after.segments[0]));
  const child=fork(fileURLToPath(import.meta.url),['project-process-child',root,value.data,segmentFile,mode],{stdio:['ignore','pipe','pipe','ipc']});
  const events=[];let stderr='';
  child.on('message',event=>events.push(event));child.stderr.on('data',value=>stderr+=value);
  const exited=new Promise(resolve=>child.once('exit',resolve));
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}});
  const until=async(event,timeout=15000)=>{
    const end=Date.now()+timeout;
    while(Date.now()<end){const found=events.find(value=>value.event===event);if(found)return found;if(child.exitCode!==null||child.signalCode!==null)throw new Error(`Child exited before ${event}: ${JSON.stringify(events)} ${stderr}`);await new Promise(resolve=>setTimeout(resolve,10));}
    throw new Error(`Timeout waiting for ${event}: ${JSON.stringify(events)} ${stderr}`);
  };
  await until('started');
  return {child,events,exited,until};
}

if(process.argv[2]!=='history-crash-child') {
  test('REM-022 separate processes cannot replay a live journal or overwrite acknowledged segment notes',async t=>{
    const value=await fixture(t),first=await projectChild(t,value,'paused-writer');
    await first.until('holding');
    const second=await projectChild(t,value,'writer');
    await new Promise(resolve=>setTimeout(resolve,300));
    const premature=second.events.find(event=>event.event==='done');
    first.child.send('release');
    const [firstResult,secondResult]=await Promise.all([first.until('done'),second.until('done')]);
    const reopened=await value.storage.loadProject(value.project.path);
    assert.equal(premature,undefined,'A second process must not recover a still-live project journal');
    assert.equal(firstResult.status,'fulfilled',JSON.stringify(firstResult));
    assert.equal(secondResult.status,'fulfilled',JSON.stringify(secondResult));
    assert.equal(reopened.segments[0].title,'Title B');assert.equal(reopened.notes['SEG-0001'],'Notes B');
    assert.deepEqual(await fs.readdir(path.join(value.project.path,'.pending')),[]);
  });
  for(const mode of ['read','recover']) test(`REM-022 ${mode} waits for another process's complete project revision`,async t=>{
    const value=await fixture(t),first=await projectChild(t,value,'paused-writer');await first.until('holding');
    const second=await projectChild(t,value,mode);await new Promise(resolve=>setTimeout(resolve,300));
    const premature=second.events.find(event=>event.event==='done');first.child.send('release');
    const results=await Promise.all([first.until('done'),second.until('done')]);
    assert.equal(premature,undefined,'Readers and recovery must share the writer lease');
    for(const result of results)assert.equal(result.status,'fulfilled',JSON.stringify(result));
    const reopened=await value.storage.loadProject(value.project.path);assert.equal(reopened.notes['SEG-0001'],'Notes A');
  });
  test('REM-022 killed project writer releases its kernel lease and the complete journal recovers',async t=>{
    const value=await fixture(t),first=await projectChild(t,value,'paused-writer');await first.until('holding');
    first.child.kill('SIGKILL');await first.exited;
    const reader=await projectChild(t,value,'read');assert.equal((await reader.until('done')).status,'fulfilled');
    const reopened=await value.storage.loadProject(value.project.path);assert.equal(reopened.segments[0].title,'Title A');assert.equal(reopened.notes['SEG-0001'],'Notes A');
    assert.deepEqual(await fs.readdir(path.join(value.project.path,'.pending')),[]);
  });
  test('REM-022 canonical aliases share one project lease and nested queues remain re-entrant',async t=>{
    const value=await fixture(t),alias=path.join(value.root,'project-alias');
    await fs.symlink(value.project.path,alias,process.platform==='win32'?'junction':'dir');
    await projectQueue(alias,()=>projectQueue(value.project.path,async()=>{}));
    const first=await projectChild(t,value,'hold-lease');await first.until('holding');
    const second=await projectChild(t,value,'lease',alias);await new Promise(resolve=>setTimeout(resolve,300));
    const premature=second.events.find(event=>event.event==='done');first.child.send('release');
    const results=await Promise.all([first.until('done'),second.until('done')]);
    assert.equal(premature,undefined,'Equivalent filesystem paths must not create independent leases');
    for(const result of results)assert.equal(result.status,'fulfilled',JSON.stringify(result));
  });
  test('DI-003 deleted research sources are explicit tombstones; Undo resolves them without losing historical text',async t=>{
    const value=await fixture(t),root=value.project.path,stamp=new Date().toISOString(),research=emptyResearchWorkspace();
    research.cases=[{id:'case-1',title:'Historical case',description:'Case evidence',notes:'Keep case notes',color:'#94602f',status:'Open',tags:[],segmentIds:['SEG-0002'],evidenceIds:[],relationshipIds:['rel-1'],provider:'none',messages:[],createdAt:stamp,updatedAt:stamp}];
    research.relationships=[{id:'rel-1',from:{kind:'segment',id:'SEG-0002'},to:{kind:'case',id:'case-1'},type:'supports',notes:'Keep relationship rationale',createdAt:stamp,updatedAt:stamp}];
    research.reports=[{id:'report-1',title:'Historical quotation',subtitle:'',blocks:[{id:'quote-1',type:'quotation',text:'Keep exact historical quote',evidenceRef:{kind:'segment',id:'SEG-0002'}}],createdAt:stamp,updatedAt:stamp}];
    research.events=[{id:'event-1',title:'Dated evidence',description:'Keep event',notes:'',date:'1954',precision:'year',category:'history',confidence:'high',sourceRefs:[{kind:'segment',id:'SEG-0002'}],segmentIds:['SEG-0002'],caseIds:['case-1'],createdAt:stamp,updatedAt:stamp}];
    await value.storage.saveResearchWorkspace(root,research);await value.storage.trashSegment(root,'SEG-0002');
    const persisted=JSON.parse(await fs.readFile(path.join(root,'research.json'),'utf8'));assert.deepEqual(persisted.missingSegmentIds,['SEG-0002']);
    const reopened=await value.storage.loadProject(root);assert.match(reopened.warnings.join('\n'),/Missing research source.*SEG-0002/);
    const {renderEvidenceReport}=require('../dist-electron/electron/report.js');
    assert.match(renderEvidenceReport(reopened.research.reports[0],reopened.research,reopened.segments),/Keep exact historical quote/);
    assert.match(renderEvidenceReport(reopened.research.reports[0],reopened.research,reopened.segments),/Missing segment reference/);
    assert.deepEqual(reopened.research.reports,research.reports);assert.deepEqual(reopened.research.relationships,research.relationships);assert.deepEqual(reopened.research.events,research.events);
    const stale=await value.storage.saveResearchWorkspace(root,research);assert.deepEqual(stale.missingSegmentIds,['SEG-0002'],'A stale renderer cannot clear the server-derived tombstone');
    const restored=await value.storage.restoreProjectHistory(root,value.after);assert.deepEqual(restored.research.missingSegmentIds,[]);assert.deepEqual(restored.research.cases[0].segmentIds,['SEG-0002']);assert.deepEqual(restored.research.reports,research.reports);
  });
  test('DI-003 stale and unknown live-link endpoints are rejected under the project queue',async t=>{
    const value=await fixture(t),root=value.project.path;
    await value.storage.trashSegment(root,'SEG-0002');
    await assert.rejects(value.storage.saveLinks(root,value.after.links),/missing|deleted|unavailable/i);
    const reopened=await value.storage.loadProject(root);assert.deepEqual(reopened.links,[]);assert.equal(reopened.segments.length,1);
    await assert.rejects(value.storage.restoreProjectHistory(root,{...value.before,links:value.after.links}),/missing|deleted|unavailable/i);
  });
  test('DI-003 deletion crash recovers live graph and persisted research tombstones together',async t=>{
    const value=await fixture(t),root=value.project.path,research=emptyResearchWorkspace(),stamp=new Date().toISOString();
    research.reports=[{id:'crash-report',title:'Retained quote',subtitle:'',blocks:[{id:'block-1',type:'quotation',text:'Historical text',evidenceRef:{kind:'segment',id:'SEG-0002'}}],createdAt:stamp,updatedAt:stamp}];
    await value.storage.saveResearchWorkspace(root,research);
    const reopened=await crashHistory(value,value.before,'delete');
    assert.deepEqual(reopened.links,[]);assert.deepEqual(reopened.research.missingSegmentIds,['SEG-0002']);assert.deepEqual(reopened.research.reports,research.reports);
    assert.match(reopened.warnings.join('\n'),/Missing research source/);
  });
  for(const fault of ['journal','move','document']) test(`DI-002 crash after history ${fault} recovers a complete revision`,async t=>{
    const value=await fixture(t),reopened=await crashHistory(value,value.before,fault);
    assert.deepEqual(reopened.segments.map(s=>s.id),['SEG-0001']);assert.deepEqual(reopened.links,[]);
    assert.ok(reopened.links.every(l=>reopened.segments.some(s=>s.id===l.from)&&reopened.segments.some(s=>s.id===l.to)));
    assert.equal(reopened.notes['SEG-0001'],'First notes');assert.equal((await fs.readdir(path.join(value.project.path,'.pending'))).filter(n=>n.endsWith('.json')).length,0);
    const restored=await value.storage.restoreProjectHistory(value.project.path,value.after);
    assert.deepEqual(restored.segments.map(s=>s.id),['SEG-0001','SEG-0002']);assert.equal(restored.links.length,1);
    assert.equal(await fs.readFile(path.join(value.project.path,'segments','SEG-0002','sources','original.dat'),'utf8'),'untouched evidence bytes');
    assert.match(await fs.readFile(path.join(value.project.path,'segments','SEG-0002','conversation','messages.jsonl'),'utf8'),/canonical preserved/);
  });
  test('DI-002 crash during Redo folder restoration preserves notes, links, sources and chat',async t=>{
    const value=await fixture(t);await value.storage.restoreProjectHistory(value.project.path,value.before);
    const reopened=await crashHistory(value,value.after,'restore');
    assert.deepEqual(reopened.segments.map(s=>s.id),['SEG-0001','SEG-0002']);assert.equal(reopened.links.length,1);
    assert.equal(reopened.notes['SEG-0002'],'Second irreplaceable notes');
    assert.equal(await fs.readFile(path.join(value.project.path,'segments','SEG-0002','sources','original.dat'),'utf8'),'untouched evidence bytes');
  });
  test('DI-002 aborted staging leaves all source folders and documents untouched',async t=>{
    const value=await fixture(t),root=value.project.path,source=path.join(root,'segments','SEG-0002'),target=path.join(root,'.trash','abort-second');
    const before=await fs.readFile(path.join(root,'project.json'),'utf8');
    await assert.rejects(documents.documentTransaction(root,async()=>{
      await documents.moveDocumentPath(root,source,target);
      await documents.ensureDocumentDirectory(path.join(root,'segments','SEG-0009','sources'));
      await documents.writeJson(path.join(root,'project.json'),{...value.project,name:'must not persist'});
      throw new Error('injected staging failure');
    }),/injected staging failure/);
    await fs.access(source);await assert.rejects(fs.access(target));await assert.rejects(fs.access(path.join(root,'segments','SEG-0009')));
    assert.equal(await fs.readFile(path.join(root,'project.json'),'utf8'),before);
  });
  test('DI-002 staged history never creates directories at move destinations before commit',async t=>{
    const value=await fixture(t),root=value.project.path;
    await value.storage.restoreProjectHistory(root,value.before);
    const bundle=await value.storage.restoreProjectHistory(root,value.after);
    assert.equal(bundle.segments.length,2);assert.equal(bundle.notes['SEG-0002'],'Second irreplaceable notes');
    assert.equal(await fs.readFile(path.join(root,'segments','SEG-0002','conversation','messages.jsonl'),'utf8'),'canonical preserved conversation\n');
    const linked=JSON.parse(await fs.readFile(path.join(root,'segments','SEG-0002','links.json'),'utf8'));assert.deepEqual(linked,value.after.links);
  });
  test('DI-002 recovery validates every path before any document or move changes',async t=>{
    const value=await fixture(t),root=value.project.path,before=await fs.readFile(path.join(root,'project.json'),'utf8');
    const directory=path.join(root,'.pending');await fs.mkdir(directory,{recursive:true});const file=path.join(directory,'00000000-0000-0000-0000-000000000001.json');
    const journal={version:2,moves:[{from:'segments/SEG-0002',to:'.trash/invalid-move',kind:'directory'}],directories:[],writes:[{path:'project.json',data:'invalid replacement'},{path:'../escape.json',data:'outside'}]};
    await fs.writeFile(file,JSON.stringify(journal));await assert.rejects(documents.recoverDocuments(root),/Unsafe recovery path/);
    assert.equal(await fs.readFile(path.join(root,'project.json'),'utf8'),before);await fs.access(path.join(root,'segments','SEG-0002'));await assert.rejects(fs.access(path.join(root,'.trash','invalid-move')));
  });
  test('DI-002 legacy write-only journals remain recoverable',async t=>{
    const value=await fixture(t),root=value.project.path,directory=path.join(root,'.pending');await fs.mkdir(directory,{recursive:true});
    const file=path.join(directory,'00000000-0000-0000-0000-000000000002.json');await fs.writeFile(file,JSON.stringify({version:1,writes:[{path:'segments/SEG-0001/notes.md',data:'Legacy recovery'}]}));
    const reopened=await value.storage.loadProject(root);assert.equal(reopened.notes['SEG-0001'],'Legacy recovery');await assert.rejects(fs.access(file));
  });
}
