import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
const output=process.env.CLAIMSPAN_TEST_OUTPUT||await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-export-ui-'));process.env.CLAIMSPAN_TEST_OUTPUT=output;
const port=net.createServer();await new Promise(r=>port.listen(0,'127.0.0.1',r));process.env.CLAIMSPAN_TEST_CDP_PORT=String(port.address().port);await new Promise(r=>port.close(r));
const {find,wait,artifacts}=await import('./reliability-ui-harness.mjs');await fs.mkdir(artifacts,{recursive:true});
const child=spawn(process.execPath,[path.join(import.meta.dirname,'reliability-ui-harness.mjs'),'start'],{env:process.env,stdio:['ignore','pipe','pipe']});for(const stream of[child.stdout,child.stderr])stream.on('data',c=>fs.appendFile(path.join(artifacts,'harness.log'),c).catch(()=>{}));
let p;const results=[];
async function check(name,fn){try{results.push({name,status:'PASS',detail:await fn()})}catch(error){results.push({name,status:'FAIL',error:String(error),stack:error.stack})}}
try{
 p=await find(`!!document.querySelector('.expanded-text [data-word-index="10"]')`,60000);
 const projectPath=await p.eval('window.claimspanApi.getWindowState().then(s=>s.projectPath)');
 await p.eval(`(async()=>{const b=await window.claimspanApi.loadProject(${JSON.stringify(projectPath)});b.research.reports.push({id:'export-check',title:'Approved output',subtitle:'',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),blocks:[{id:'p',type:'paragraph',text:'Portable proof'}]});await window.claimspanApi.saveResearchWorkspace(${JSON.stringify(projectPath)},b.research)})()`);
 await check('REM-017 chosen report PDF outside workspace can be revealed without expanding authority',async()=>{
  const target=await p.eval(`window.claimspanApi.exportEvidenceReport(${JSON.stringify(projectPath)},'export-check')`);assert.equal(target,await fs.realpath(path.join(output,'report.pdf')));assert.ok((await fs.stat(target)).size>1000);
  await p.eval(`window.claimspanApi.reveal(${JSON.stringify(target)})`);return{target,bytes:(await fs.stat(target)).size};
 });
 await check('REM-017 chosen project archive returns canonical approved path',async()=>{
  const target=await p.eval(`window.claimspanApi.exportProjectArchive(${JSON.stringify(projectPath)},{exportType:'research',includeClips:false,includeAttachedSources:false})`);assert.equal(target,await fs.realpath(path.join(output,'project.claimspan')));await p.eval(`window.claimspanApi.reveal(${JSON.stringify(target)})`);return{target};
 });
 // The neighboring unapproved file is not granted just because an output was.
 await fs.writeFile(path.join(output,'unapproved.txt'),'Not chosen by any dialog');
 await check('Export approval never authorizes a neighboring unchosen file',async()=>{await assert.rejects(p.eval(`window.claimspanApi.reveal(${JSON.stringify(path.join(output,'unapproved.txt'))})`),/Only workspace or user-approved/);return{rejected:true}});
}catch(error){results.push({name:'export setup',status:'FAIL',error:String(error),stack:error.stack})}
finally{await fs.writeFile(path.join(artifacts,'results.json'),JSON.stringify({platform:process.platform,output,results},null,2));await p?.eval('window.claimspanApi.quit()').catch(()=>{});p?.close();await wait(500);child.kill('SIGTERM');}
console.log(JSON.stringify({output,results}));if(results.some(r=>r.status!=='PASS'))process.exitCode=1;
