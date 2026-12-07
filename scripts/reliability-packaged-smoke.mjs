// Run the installed binary as the calling user, with a dedicated test profile.
// No sandbox-disabling flags, application test hooks, or fake renderer.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import net from 'node:net';
const [binary,output,profile,phase='fresh']=process.argv.slice(2);
if(!binary||!output||!profile)throw new Error('binary output profile [fresh|upgrade|reinstall] required');
await fs.mkdir(output,{recursive:true});await fs.mkdir(profile,{recursive:true});
const server=net.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));
const port=server.address().port;await new Promise(r=>server.close(r));
const wait=ms=>new Promise(r=>setTimeout(r,ms)),logs=[],pending=new Map(),events=[];
let app,socket,sequence=0,launchedAt,firstRendererMs,firstUiMs;
function call(method,params={}){return new Promise((resolve,reject)=>{
  const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timeout '+method));},15000);
  pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));
});}
async function evaluate(expression){
  const response=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
  if(response.error||response.result?.exceptionDetails)throw new Error(JSON.stringify(response));
  return response.result?.result?.value;
}
let result;
try{
  // A new Chromium profile alone still permits intentional legacy-profile
  // migration. Isolate the OS app-data lookup too, without changing HOME.
  const isolatedAppData=path.join(profile,'isolated-app-data');
  await fs.mkdir(isolatedAppData,{recursive:true});
  const appEnv={...process.env,...(process.platform==='win32'?{APPDATA:isolatedAppData,LOCALAPPDATA:path.join(profile,'isolated-local-data')}:{XDG_CONFIG_HOME:isolatedAppData})};
  launchedAt=performance.now();
  app=spawn(binary,[`--remote-debugging-port=${port}`,`--user-data-dir=${profile}`],{env:appEnv,stdio:['ignore','pipe','pipe']});
  app.stdout.on('data',v=>logs.push(String(v)));app.stderr.on('data',v=>logs.push(String(v)));
  app.on('error',error=>logs.push(String(error)));
  let target;const deadline=Date.now()+25000;
  while(Date.now()<deadline&&app.exitCode===null&&app.signalCode===null){
    const targets=await fetch(`http://127.0.0.1:${port}/json/list`).then(r=>r.json()).catch(()=>[]);
    target=targets.find(t=>t.type==='page');if(target)break;await wait(100);
  }
  assert.ok(target,'Installed application did not create a renderer: '+logs.join('').slice(-4000));
  firstRendererMs=Math.round(performance.now()-launchedAt);
  socket=new WebSocket(target.webSocketDebuggerUrl);
  socket.onmessage=e=>{const v=JSON.parse(e.data);if(pending.has(v.id)){const p=pending.get(v.id);clearTimeout(p.timer);pending.delete(v.id);p.resolve(v);}else events.push(v);};
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  await call('Runtime.enable');await call('Log.enable');await call('Page.enable');
  const uiDeadline=Date.now()+15000;
  while(Date.now()<uiDeadline&&!await evaluate("!!window.claimspanApi && document.body.innerText.includes('Choose Research Workspace')"))await wait(100);
  assert.equal(await evaluate("document.body.innerText.includes('Choose Research Workspace')"),true);
  firstUiMs=Math.round(performance.now()-launchedAt);
  assert.equal(await evaluate('location.protocol'),'file:');
  assert.equal(await evaluate('document.title'),'claimspan');
  const before=await evaluate('window.claimspanApi.getPreferences()');
  if(phase!=='fresh')assert.equal(before.theme,'light','Upgrade/uninstall must preserve the profile sentinel');
  const saved=await evaluate("window.claimspanApi.savePreferences({theme:'light'})");
  assert.equal(saved.theme,'light');
  const screenshot=await call('Page.captureScreenshot',{format:'png'});
  await fs.writeFile(path.join(output,'first-launch.png'),Buffer.from(screenshot.result.data,'base64'));
  const errors=events.filter(e=>e.method==='Runtime.exceptionThrown'||e.method==='Log.entryAdded'&&e.params?.entry?.level==='error');
  assert.deepEqual(errors,[]);
  await evaluate('window.claimspanApi.quit();true');
  const quitDeadline=Date.now()+15000;
  while(app.exitCode===null&&app.signalCode===null&&Date.now()<quitDeadline)await wait(100);
  assert.equal(app.exitCode,0,'Native quit did not finish cleanly');
  result={status:'PASS',binary,profile,phase,firstRendererMs,firstUiMs,preferencesBefore:before.theme,preferencesAfter:saved.theme,rendererErrors:0};
}catch(error){
  result={status:'FAIL',binary,profile,phase,error:String(error),stack:error.stack};process.exitCode=1;
  if(socket?.readyState===WebSocket.OPEN){
    const state=await evaluate('({text:document.body.innerText,html:document.body.innerHTML,url:location.href,title:document.title,api:!!window.claimspanApi})').catch(e=>({error:String(e)}));
    await fs.writeFile(path.join(output,'failure-state.json'),JSON.stringify({state,events},null,2));
    const shot=await call('Page.captureScreenshot',{format:'png'}).catch(()=>null);
    if(shot?.result?.data)await fs.writeFile(path.join(output,'failure.png'),Buffer.from(shot.result.data,'base64'));
  }
}
finally{
  socket?.close();for(const p of pending.values())clearTimeout(p.timer);
  if(app&&app.exitCode===null&&app.signalCode===null)app.kill('SIGTERM');
  await fs.writeFile(path.join(output,'electron.log'),logs.join(''));
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}
