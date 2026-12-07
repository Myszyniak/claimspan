import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
const repo=process.env.CLAIMSPAN_TEST_APP_ROOT||path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),require=createRequire(path.join(repo,'package.json'));
const output=process.env.CLAIMSPAN_TEST_OUTPUT?path.join(process.env.CLAIMSPAN_TEST_OUTPUT,'artifacts'):(process.argv[2]||await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-stateful-evidence-')));
await fs.mkdir(output,{recursive:true});
const {StorageService}=require(path.join(repo,'dist-electron/electron/storage.js'));
const {createSegment}=require(path.join(repo,'dist-electron/src/lib/research.js'));
const {invalidateProject}=require(path.join(repo,'dist-electron/electron/ownership.js'));
const runRoot=await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-project-fuzz-')),workspace=path.join(runRoot,'workspace'),appData=path.join(runRoot,'appdata');
let storage=new StorageService(appData);await storage.initializeWorkspace(workspace);
const results={runRoot,seeds:[],startedAt:new Date().toISOString(),operations:0};
function rng(seed){let x=seed>>>0;return()=>{x^=x<<13;x^=x>>>17;x^=x<<5;return(x>>>0)/2**32;};}
for(const seed of [38190,20261130,0x10203040,0xDEADBEEF,0xFEEDC0DE]){
  const start=performance.now(),random=rng(seed),choose=a=>a[Math.floor(random()*a.length)],actions=[];
  let p=await storage.createProject(workspace,`Project fuzz ${seed}`,'');const segments=new Map(),notes=new Map(),reserved=new Set();let links=[],context='';
  let error;
  try{for(let i=0;i<1000;i++){
    const ids=[...segments.keys()],id=choose(ids),op=Math.floor(random()*8);
    if(op===0||!ids.length){const s=createSegment({segments:[...segments.values()],reservedIds:[...reserved],lanes:p.lanes,start:i/10,end:i/10+1,transcript:`Seed ${seed} action ${i} Ω`});p={...p,lanes:[...p.lanes,s.lane]};await storage.saveProject(p);await storage.saveSegment(p.path,s.segment,'Initial notes');segments.set(s.segment.id,s.segment);notes.set(s.segment.id,'Initial notes');reserved.add(s.segment.id);actions.push(['create',s.segment.id]);}
    else if(op===1){const value={...segments.get(id),title:`Edited ${seed}-${i}`};await storage.saveSegment(p.path,value);segments.set(id,value);actions.push(['edit',id,value.title]);}
    else if(op===2){const text=`Long notes Ω ${seed}-${i}\n`.repeat(i%5);await storage.saveNotes(p.path,id,text);notes.set(id,text);actions.push(['notes',id,text]);}
    else if(op===3){await storage.trashSegment(p.path,id);segments.delete(id);notes.delete(id);links=links.filter(l=>l.from!==id&&l.to!==id);actions.push(['trash',id]);}
    else if(op===4&&ids.length>1){const to=choose(ids.filter(x=>x!==id));const link={id:`link-${seed}-${i}`,from:id,to,type:'supports',notes:'reference model',createdAt:new Date().toISOString()};links.push(link);await storage.saveLinks(p.path,links);actions.push(['link',id,to]);}
    else if(op===5){context=`Context ${seed}-${i}`;await storage.saveProjectContext(p.path,context);actions.push(['context',context]);}
    else if(op===6){const invalid={...segments.get(id),start:10,end:2};await assert.rejects(storage.saveSegment(p.path,invalid));actions.push(['invalid-time-rejected',id]);}
    else{invalidateProject(p.path,true);await assert.rejects(storage.saveNotes(p.path,id,'SHOULD NOT WRITE'));storage=new StorageService(appData);actions.push(['close-reopen']);}
    const actual=await storage.loadProject(p.path);p=actual.project;
    assert.deepEqual(actual.segments.map(s=>s.id).sort(),[...segments.keys()].sort());
    for(const s of actual.segments){assert.equal(s.title,segments.get(s.id).title);assert.equal(s.transcriptSnapshot,segments.get(s.id).transcriptSnapshot);assert.equal(actual.notes[s.id],notes.get(s.id));}
    // Independently compare the canonical segment JSON, not only the loaded UI bundle.
    for(const s of actual.segments){const persisted=JSON.parse(await fs.readFile(path.join(p.path,'segments',s.id,'segment.json'),'utf8'));assert.equal(persisted.title,segments.get(s.id).title);assert.equal(persisted.transcriptSnapshot,segments.get(s.id).transcriptSnapshot);}
    assert.deepEqual(actual.links,links);assert.equal((await storage.getProjectContext(p.path)).trimEnd(),context);
    assert.ok(actual.links.every(l=>segments.has(l.from)&&segments.has(l.to)));results.operations++;
  }}catch(e){error={message:String(e),stack:e.stack};}
  const row={seed,status:error?'FAIL':'PASS',steps:actions.length,milliseconds:Math.round(performance.now()-start),remainingSegments:segments.size,error};results.seeds.push(row);console.log(JSON.stringify(row));
  await fs.writeFile(path.join(output,`project-seed-${seed}.json`),JSON.stringify({seed,projectPath:p.path,actions,error},null,2));
}
results.finishedAt=new Date().toISOString();await fs.writeFile(path.join(output,'project-fuzz-results.json'),JSON.stringify(results,null,2));

if(results.seeds.some(row=>row.status!=='PASS'))process.exitCode=1;
