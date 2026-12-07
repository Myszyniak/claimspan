// Cross-platform real Electron harness. Run with xvfb-run on headless Linux; no GUI mocks.
import {spawn,execFileSync} from 'node:child_process';
import {promises as fs} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import os from 'node:os';
const root=process.env.CLAIMSPAN_TEST_APP_ROOT||path.resolve(import.meta.dirname,'..'), require=createRequire(path.join(root,'package.json'));
export const base=process.env.CLAIMSPAN_TEST_OUTPUT||path.join(os.tmpdir(),'claimspan-ui-regression'), artifacts=base+'/artifacts';
export const wait=ms=>new Promise(r=>setTimeout(r,ms));
export class Page {
 constructor(target){this.target=target;this.seq=0;this.pending=new Map();this.events=[];}
 async open(){this.ws=new WebSocket(this.target.webSocketDebuggerUrl);this.ws.onmessage=e=>{const v=JSON.parse(e.data);if(v.id){const p=this.pending.get(v.id);if(p){clearTimeout(p.timer);this.pending.delete(v.id);p.resolve(v);}}else{this.events.push(v);if(v.method==='Runtime.exceptionThrown'||v.method==='Log.entryAdded')fs.appendFile(artifacts+'/renderer.jsonl',JSON.stringify({target:this.target.id,...v})+'\n').catch(()=>{});}};await new Promise((r,j)=>{this.ws.onopen=r;this.ws.onerror=j});for(const m of ['Runtime.enable','Page.enable','Log.enable'])await this.call(m);return this;}
 call(method,params={}){return new Promise((resolve,reject)=>{const id=++this.seq;const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error('CDP timeout '+method));},15000);this.pending.set(id,{resolve,reject,timer});this.ws.send(JSON.stringify({id,method,params}));});}
 async eval(expression){const r=await this.call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.error||r.result?.exceptionDetails)throw new Error(JSON.stringify(r.error||r.result.exceptionDetails));return r.result.result.value;}
 async until(expr,label,timeout=15000){const start=Date.now();while(Date.now()-start<timeout){if(await this.eval(expr).catch(()=>false))return;await wait(100);}throw new Error('Timeout '+label);}
 async click(sel){return this.eval(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)throw new Error('Missing '+${JSON.stringify(sel)});e.click();return true})()`);}
 async text(txt,scope='document'){return this.eval(`(()=>{const e=[...${scope}.querySelectorAll('button,summary,[role=tab]')].find(e=>e.textContent.trim().includes(${JSON.stringify(txt)}));if(!e)throw new Error('Missing text '+${JSON.stringify(txt)});e.click();return true})()`);}
 async fill(sel,value,index=0){return this.eval(`(()=>{const e=document.querySelectorAll(${JSON.stringify(sel)})[${index}];if(!e)throw new Error('Missing field');const p=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);}
 async shot(name){const r=await this.call('Page.captureScreenshot',{format:'png'});await fs.writeFile(artifacts+'/'+name+'.png',Buffer.from(r.result.data,'base64'));}
 async foreground(){await this.call('Page.bringToFront');await this.eval('window.focus()');}
 async mouse(type,x,y,more={}){if(type==='mousePressed'||type==='mouseWheel')await this.foreground();return this.call('Input.dispatchMouseEvent',{type,x,y,...more});}
 async key(key,more={}){await this.foreground();await this.call('Input.dispatchKeyEvent',{type:'keyDown',key,...more});await this.call('Input.dispatchKeyEvent',{type:'keyUp',key,...more});}
 async physicalClick(sel){await this.eval(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({block:'center',inline:'center',behavior:'instant'})`);await wait(50);const r=await this.eval(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)throw new Error('Missing physical click target '+${JSON.stringify(sel)});const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,hit=document.elementFromPoint(x,y);if(!hit||!e.contains(hit))throw new Error('Physical click target obscured: '+${JSON.stringify(sel)}+' hit '+hit?.outerHTML);return{x,y}})()`);await this.mouse('mousePressed',r.x,r.y,{button:'left',buttons:1,clickCount:1});await this.mouse('mouseReleased',r.x,r.y,{button:'left',buttons:0,clickCount:1});}
 close(){this.ws.close();}
}
export async function targets(){const {port}=JSON.parse(await fs.readFile(base+'/state.json','utf8'));return fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());}
export async function find(expr,timeout=15000){const start=Date.now();while(Date.now()-start<timeout){for(const t of await targets().catch(()=>[])){if(t.type!=='page')continue;const p=await new Page(t).open();if(await p.eval(expr).catch(()=>false))return p;p.close();}await wait(100);}throw new Error('Target not found '+expr);}
if(process.argv[2]==='start'){
 await fs.mkdir(artifacts,{recursive:true});await fs.mkdir(base+'/workspace',{recursive:true});await fs.mkdir(base+'/profile',{recursive:true});
 const audio=base+'/source.wav',srt=base+'/long-real-transcript.srt';
 execFileSync(path.join(root,'third_party','ffmpeg',process.platform==='win32'?'win32-x64':'linux-x64',process.platform==='win32'?'ffmpeg.exe':'ffmpeg'),['-hide_banner','-loglevel','error','-y','-f','lavfi','-i','sine=frequency=440:sample_rate=16000','-t','120',audio]);
 const stamp=s=>`00:${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')},000`;
 const sentence='Evidence alpha researcher truth water sky море небо 海洋 Français Ελληνικά 東京 source attribution timestamp';
 let subtitle='';for(let i=0;i<120;i++)subtitle+=`${i+1}\n${stamp(i)} --> ${stamp(i+1)}\n${Array(7).fill(sentence).join(' ')} unique${i}\n\n`;
 await fs.writeFile(srt,subtitle);await fs.writeFile(base+'/notes.md','# Audit document\n\n'+'Selectable attributed evidence — море 海洋. '.repeat(250));
 const plan={open:{'Choose Research Workspace':[[base+'/workspace']],'Add Source Media':[[audio],...JSON.parse(process.env.CLAIMSPAN_TEST_MEDIA_FILES||'[]').map(file=>[file])],'Import transcript':[[srt]],'Add files to Evidence Matrix':[[base+'/notes.md']]},save:{'Export complete Evidence Matrix Canvas':[base+'/canvas.svg'],'Export Evidence Report as PDF':[base+'/report.pdf'],'Export claimspan Project':[base+'/project.claimspan'],'Export Evidence Matrix bundle':[base+'/matrix.claimspan-matrix']},message:JSON.parse(process.env.CLAIMSPAN_TEST_MESSAGE_DIALOGS||'{}')};
 const port=Number(process.env.CLAIMSPAN_TEST_CDP_PORT||19841);
 let entry='.';
 if(process.env.CLAIMSPAN_TEST_WINDOW_CONTROL_PORT){entry=path.join(base,'window-control.cjs');await fs.copyFile(new URL('./reliability-window-control.cjs',import.meta.url),entry);}
 const electron=spawn(process.env.CLAIMSPAN_ELECTRON_PATH||require('electron'),[entry,`--remote-debugging-port=${port}`,'--user-data-dir='+base+'/profile'],{cwd:root,env:{...process.env,CLAIMSPAN_TEST_APP_ROOT:root,CLAIMSPAN_E2E_DIALOGS:JSON.stringify(plan)},stdio:['ignore','pipe','pipe']});
 for(const stream of [electron.stdout,electron.stderr])stream.on('data',c=>fs.appendFile(artifacts+'/electron.log',c).catch(()=>{}));
 await fs.writeFile(base+'/state.json',JSON.stringify({port,electron:electron.pid,workspace:base+'/workspace',profile:base+'/profile',base}));
 try{const home=await find(`document.body.innerText.includes('Choose Research Workspace')||document.body.innerText.includes('Your research')`,30000);if(await home.eval(`document.body.innerText.includes('Choose Research Workspace')`)){await home.text('Choose Folder');await home.until(`document.body.innerText.includes('Your research')`,'home');}
 await home.text('New Project');await home.fill('.modal input','UI Audit Ελληνικά 海洋');await home.fill('.modal textarea','Permanent ownership/selection regression fixture');await home.text('Create Project',`document.querySelector('.modal')`);
 const p=await find(`document.querySelector('.project-shell')!==null`);await p.text('Add Source Media');await p.until(`document.querySelector('.modal')?.innerText.includes('How should this file be added?')`,'source choice');await p.text('Add Source Media',`document.querySelector('.modal')`);await p.until(`document.querySelector('.timeline-frame')!==null`,'timeline',30000);await p.click('[aria-label="Import transcript"]');await p.text('Import SRT/VTT');await p.until(`document.querySelector('.transcript-label small')?.textContent!=='—'`,'transcript');await p.click('[data-dock-tab-id="transcript"]');await p.until(`document.querySelectorAll('.expanded-text [data-word-index]').length>3`,'words');await p.shot('initial-project');console.log(JSON.stringify({ready:true,wordCount:await p.eval(`document.querySelector('.transcript-label small')?.textContent`),base}));p.close();home.close();
 }catch(e){console.error(e);electron.kill('SIGTERM');process.exitCode=1;}
 const shutdown=()=>{electron.kill('SIGTERM');process.exit(0);};process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
}
