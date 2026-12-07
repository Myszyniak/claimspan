import assert from 'node:assert/strict';
import {startXvfb} from './e2e-platform.mjs';
import {spawn} from 'node:child_process';
import {promises as fs} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {inflateSync} from 'node:zlib';
const root=process.env.CLAIMSPAN_TEST_APP_ROOT||path.resolve(import.meta.dirname,'..'),require=createRequire(path.join(root,'package.json'));
const {addMatrixNode,renderEvidenceMatrixSvg}=require(path.join(root,'dist-electron/src/lib/evidenceMatrix.js'));
const output=process.env.CLAIMSPAN_TEST_OUTPUT||await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-large-canvas-'));process.env.CLAIMSPAN_TEST_OUTPUT=output;
const port=net.createServer();await new Promise(r=>port.listen(0,'127.0.0.1',r));process.env.CLAIMSPAN_TEST_CDP_PORT=String(port.address().port);await new Promise(r=>port.close(r));
const {find,wait,artifacts}=await import('./reliability-ui-harness.mjs');await fs.mkdir(artifacts,{recursive:true});
let xvfb;if(process.platform!=='win32'){xvfb=await startXvfb();process.env.DISPLAY=xvfb.display;}
const child=spawn(process.execPath,[path.join(import.meta.dirname,'reliability-ui-harness.mjs'),'start'],{env:process.env,stdio:['ignore','pipe','pipe']});for(const stream of[child.stdout,child.stderr])stream.on('data',c=>fs.appendFile(path.join(artifacts,'harness.log'),c).catch(()=>{}));
let p,home;const results=[];
try{
 p=await find('!!document.querySelector(".expanded-text [data-word-index]")',60000);
 const workspace=await p.eval('window.claimspanApi.getPreferences().then(p=>p.workspacePath)');
 let {matrix}=await p.eval(`window.claimspanApi.createEvidenceMatrix(${JSON.stringify(workspace)},'Large Canvas regression','600 nodes / 1200 relationships')`);
 for(let i=0;i<600;i++)matrix=addMatrixNode(matrix,{kind:'note',title:'Evidence '+i,text:'Source '+i+' Ω research',x:(i%30)*140,y:Math.floor(i/30)*70,width:120,height:60,color:i%2?'#58718c':'#94602f'});
 for(let i=0;i<1200;i++)matrix.edges.push({id:'edge-'+i,fromNodeId:matrix.nodes[i%600].id,toNodeId:matrix.nodes[(i+(i<600?1:30))%600].id,type:'supports',notes:'',fromSide:'right',toSide:'left',createdAt:matrix.createdAt,updatedAt:matrix.updatedAt});
 const expected=renderEvidenceMatrixSvg(matrix,'dark');
 assert.ok(expected.width*expected.height*4>=20_000_000&&expected.width*expected.height*4<40_000_000);
 await p.eval(`window.claimspanApi.saveEvidenceMatrix(${JSON.stringify(workspace)},${JSON.stringify(matrix)})`);
 home=await find('document.body.innerText.includes("Your research")');await home.call('Page.reload');
 await home.until('document.body.innerText.includes("Large Canvas regression")','Matrix indexed');
 const started=Date.now();await home.text('Large Canvas regression');p=home;
 await p.until('document.querySelectorAll(".matrix-node").length===600','600 native nodes rendered',30000);
 const renderMs=Date.now()-started;
 if(await p.eval('!!document.querySelector(".matrix-toolbar-menu")'))await p.click('[aria-label="Matrix tools"]');
 await p.text('Canvas screenshot');await p.eval('document.querySelectorAll(".matrix-canvas-export-dialog input[type=radio]")[1].click()');
 await p.fill('.matrix-canvas-export-dialog input[type=range]','8');
 assert.equal(await p.eval('document.querySelector(".matrix-canvas-export-dialog .button.primary").disabled'),true,'Unsafe >100MP export must be blocked');
 await p.fill('.matrix-canvas-export-dialog input[type=range]','2');
 assert.equal(await p.eval('document.querySelector(".matrix-canvas-export-dialog .button.primary").disabled'),false);
 const exportStarted=Date.now();await p.text('Choose destination and export');
 await p.until('document.body.innerText.includes("Canvas image exported")||!!document.querySelector(".matrix-canvas-export-dialog .error-box")','PNG export terminal result',60000);
 assert.equal(await p.eval('document.querySelector(".matrix-canvas-export-dialog .error-box")?.textContent'),undefined);
 const png=await fs.readFile(path.join(output,'canvas.svg.png'));
 assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
 const width=png.readUInt32BE(16),height=png.readUInt32BE(20);assert.equal(width,expected.width*2);assert.equal(height,expected.height*2);
 let offset=8;const idat=[];while(offset<png.length){const length=png.readUInt32BE(offset),type=png.toString('ascii',offset+4,offset+8);if(type==='IDAT')idat.push(png.subarray(offset+8,offset+8+length));offset+=12+length;}
 const raw=inflateSync(Buffer.concat(idat),{maxOutputLength:200_000_000});assert.ok(raw.length>=width*height*3);
 const levels=new Set();for(let i=0;i<raw.length;i+=97)levels.add(raw[i]);assert.ok(levels.size>32,'Large export must contain rendered detail, not a blank raster');
 const canonical=JSON.parse(await fs.readFile(path.join(workspace,'.claimspan','matrices',matrix.id+'.json'),'utf8'));
 assert.equal(canonical.nodes.length,600);assert.equal(canonical.edges.length,1200);
 await p.shot('large-canvas');results.push({name:'600 nodes / 1200 edges / high-resolution PNG',status:'PASS',renderMs,exportMs:Date.now()-exportStarted,width,height,bytes:png.length,decodedBytes:raw.length,levels:levels.size,png:path.join(output,'canvas.svg.png')});
}catch(error){results.push({name:'large Canvas',status:'FAIL',error:String(error),stack:error.stack});await p?.shot('failure').catch(()=>{});}
finally{await fs.writeFile(path.join(artifacts,'results.json'),JSON.stringify({platform:process.platform,output,results},null,2));await p?.eval('window.claimspanApi.quit()').catch(()=>{});p?.close();await wait(500);child.kill('SIGTERM');await xvfb?.stop();}
console.log(JSON.stringify({output,results}));if(results.some(r=>r.status!=='PASS'))process.exitCode=1;
