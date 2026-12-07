// Actual ENOSPC only on a tiny isolated tmpfs, never fill a real filesystem.
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const [scratch,output]=process.argv.slice(2);
if(process.platform!=='linux'||scratch!=='/scratch'||!output)throw new Error('Only the disposable /scratch tmpfs fixture is supported');
const stat=await fs.statfs(scratch);
assert.equal(stat.type,0x01021994,'Refuse to fill anything except tmpfs');
assert.ok(stat.blocks*stat.bsize<=16*1024*1024,'Refuse a volume larger than 16 MiB');
const require=createRequire(import.meta.url),{StorageService}=require('../dist-electron/electron/storage.js');
const {createSegment}=require('../dist-electron/src/lib/research.js');
const root=await fs.mkdtemp(path.join(scratch,'claimspan-diskfull-'));
const workspace=path.join(root,'workspace'),store=new StorageService(path.join(root,'profile'));
await fs.mkdir(output,{recursive:true});await store.initializeWorkspace(workspace);
const p=await store.createProject(workspace,'Bounded ENOSPC','');
const made=createSegment({segments:[],reservedIds:[],lanes:p.lanes,start:0,end:1,transcript:'Source evidence survives'});
await store.saveProject({...p,lanes:[...p.lanes,made.lane]});await store.saveSegment(p.path,made.segment,'Previous durable notes');
const file=path.join(p.path,'segments',made.segment.id,'notes.md'),before=await fs.readFile(file,'utf8'),filler=path.join(root,'owned-filler.bin'),results=[];
async function fill(){
 const handle=await fs.open(filler,'wx');let bytes=0;
 try{for(;;){const r=await handle.write(Buffer.alloc(65536,0x5a));bytes+=r.bytesWritten;if(!r.bytesWritten)throw new Error('Filler made no progress');}}
 catch(error){if(error.code!=='ENOSPC')throw error;}
 finally{await handle.close();}
 return bytes;
}
async function check(name,run){try{results.push({name,status:'PASS',detail:await run()});}catch(error){results.push({name,status:'FAIL',error:String(error),stack:error.stack});}}
await check('Actual full volume rejects new transaction without truncating existing evidence',async()=>{
 const bytes=await fill();await assert.rejects(store.saveNotes(p.path,made.segment.id,'Attempted oversized replacement '.repeat(4096)),{code:'ENOSPC'});
 assert.equal(await fs.readFile(file,'utf8'),before);await fs.unlink(filler);
 const recovered=await store.loadProject(p.path);assert.equal(recovered.notes[made.segment.id],before.trimEnd());
 await store.saveNotes(p.path,made.segment.id,'Successful retry');assert.match(await fs.readFile(file,'utf8'),/Successful retry/);
 return{bytes,volumeBytes:stat.blocks*stat.bsize};
});
await fs.unlink(filler).catch(error=>{if(error.code!=='ENOENT')throw error;});
await check('Actual full volume after durable journal replays coherently once space is restored',async()=>{
 const rename=fs.rename;let injected=false,bytes=0;
 const desired='Recover journalled evidence '.repeat(256);
 fs.rename=async(from,to)=>{await rename.call(fs,from,to);if(!injected&&path.basename(path.dirname(String(to)))==='.pending'&&String(to).endsWith('.json')){injected=true;bytes=await fill();}};
 try{await assert.rejects(store.saveNotes(p.path,made.segment.id,desired),{code:'ENOSPC'});}
 finally{fs.rename=rename;}
 assert.equal(injected,true,'Durable journal barrier not reached');await fs.unlink(filler);
 const reopened=await store.loadProject(p.path);assert.equal(reopened.notes[made.segment.id],desired);
 await store.saveNotes(p.path,made.segment.id,'Second successful retry');assert.match(await fs.readFile(file,'utf8'),/Second successful retry/);
 const pending=await fs.readdir(path.join(p.path,'.pending'));assert.deepEqual(pending,[]);
 return{bytes,recovered:true};
});
await fs.writeFile(path.join(output,'results.json'),JSON.stringify({root,volume:stat,results},null,2));console.log(JSON.stringify({root,results}));
if(results.some(r=>r.status==='FAIL'))process.exitCode=1;
