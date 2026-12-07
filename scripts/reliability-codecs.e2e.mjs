import assert from 'node:assert/strict';
import {startXvfb} from './e2e-platform.mjs';
import {spawn,execFileSync} from 'node:child_process';
import {promises as fs} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
const root=process.env.CLAIMSPAN_TEST_APP_ROOT||path.resolve(import.meta.dirname,'..');
const fixtures=process.env.CLAIMSPAN_CODEC_FIXTURES;if(!fixtures)throw new Error('CLAIMSPAN_CODEC_FIXTURES required');
const cases=JSON.parse(await fs.readFile(path.join(fixtures,'manifest.json'),'utf8'));
const output=process.env.CLAIMSPAN_TEST_OUTPUT||await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-codecs-'));process.env.CLAIMSPAN_TEST_OUTPUT=output;
process.env.CLAIMSPAN_TEST_MEDIA_FILES=JSON.stringify(cases.map(row=>path.join(fixtures,row.file)));
const port=net.createServer();await new Promise(r=>port.listen(0,'127.0.0.1',r));process.env.CLAIMSPAN_TEST_CDP_PORT=String(port.address().port);await new Promise(r=>port.close(r));
const {find,wait,artifacts}=await import('./reliability-ui-harness.mjs');await fs.mkdir(artifacts,{recursive:true});
let xvfb;if(process.platform!=='win32'){xvfb=await startXvfb();process.env.DISPLAY=xvfb.display;}
const child=spawn(process.execPath,[path.join(import.meta.dirname,'reliability-ui-harness.mjs'),'start'],{env:process.env,stdio:['ignore','pipe','pipe']});for(const stream of[child.stdout,child.stderr])stream.on('data',c=>fs.appendFile(path.join(artifacts,'harness.log'),c).catch(()=>{}));
let home,p;const results=[];
const hash=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
try{
 p=await find('!!document.querySelector(".expanded-text [data-word-index]")',60000);
 home=await find('document.body.innerText.includes("Your research")');
 for(const [index,row] of cases.entries()){
  try{
   const file=path.join(fixtures,row.file),before=await hash(file);
   const ffprobe=path.join(root,'third_party','ffmpeg',process.platform==='win32'?'win32-x64':'linux-x64',process.platform==='win32'?'ffprobe.exe':'ffprobe');
   const info=JSON.parse(execFileSync(ffprobe,['-v','error','-show_streams','-show_format','-of','json',file],{encoding:'utf8'}));
   assert.equal(info.streams[0].codec_name,row.codec);
   await home.text('New Project');await home.fill('.modal input','Codec case '+index);await home.text('Create Project','document.querySelector(".modal")');
   p=await find(`document.querySelector(".project-identity")?.innerText.includes("Codec case ${index}")`);
   const projectPath=await p.eval('window.claimspanApi.getWindowState().then(s=>s.projectPath)');
   await p.text('Add Source Media');await p.until('!!document.querySelector(".modal")','media dialog');await p.text('Add Source Media','document.querySelector(".modal")');
   await p.until('!!document.querySelector(".timeline-frame")','media imported',30000);
   if(await p.eval('!!document.querySelector("[data-dock-tab-id=media-player]")'))await p.click('[data-dock-tab-id=media-player]');
   await p.until('document.querySelector("video,audio")?.readyState>=2','decoded media frame',60000);
   await p.eval('document.querySelector("video,audio").play()');await p.until('document.querySelector("video,audio").currentTime>.4','real playback',15000);
   await p.eval('(()=>{const m=document.querySelector("video,audio");m.pause();m.currentTime=3;return true})()');
   await p.until('!document.querySelector("video,audio").seeking&&Math.abs(document.querySelector("video,audio").currentTime-3)<.1','seek',10000);
   const media=await p.eval('(()=>{const m=document.querySelector("video,audio");return {duration:m.duration,time:m.currentTime,readyState:m.readyState,error:m.error?.message,src:m.currentSrc}})()');
   assert.ok(media.duration>=5.9&&media.duration<=6.2);assert.equal(media.error,undefined);
   assert.equal(await hash(file),before);
   const source=JSON.parse(await fs.readFile(path.join(projectPath,'media','source.json'),'utf8'));
   assert.equal(source.kind,'reference');assert.equal(await fs.realpath(source.path),await fs.realpath(file));
   await p.shot('codec-'+row.codec);results.push({name:row.file,status:'PASS',codec:info.streams[0].codec_name,media,source,sourceSha256:before});
  }catch(error){results.push({name:row.file,status:'FAIL',error:String(error),stack:error.stack});await p?.shot('failed-'+row.codec).catch(()=>{});}
 }
}catch(error){results.push({name:'codec setup',status:'FAIL',error:String(error),stack:error.stack});}
finally{await fs.writeFile(path.join(artifacts,'results.json'),JSON.stringify({platform:process.platform,output,results},null,2));await p?.eval('window.claimspanApi.quit()').catch(()=>{});p?.close();home?.close();await wait(500);child.kill('SIGTERM');await xvfb?.stop();}
console.log(JSON.stringify({output,results}));if(results.some(r=>r.status!=='PASS'))process.exitCode=1;
