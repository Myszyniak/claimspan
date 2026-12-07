import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile),tracked=new Map(),previous=new Map();
const windowsTracked=new Map(),rootBirths=new Map(),childBirths=new WeakMap();

/** Identity-aware Windows snapshot selection. A PID alone is not a lifecycle:
 * Windows retains exited parent PIDs, which may later belong to another app. */
export function selectWindowsProcessTree(rows,rootPid,rootBirth,owned=new Map(),rootLive=true){
  const validBirth=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(value);
  const identity=row=>`${row.birth}|${row.comm}`;
  const byId=new Map(rows.map(row=>[row.pid,row])),selected=new Map();
  for(const row of rows){
    if(owned.has(row.pid)&&!validBirth(row.birth))throw new Error('Unmeasurable tracked Windows process birth: '+row.pid);
    if(owned.get(row.pid)===identity(row))selected.set(row.pid,row);
  }
  const root=byId.get(rootPid);
  if(rootLive&&root){
    if(!validBirth(root.birth)||!validBirth(rootBirth))throw new Error('Unmeasurable Windows root birth: '+rootPid);
    if(root.birth===rootBirth)selected.set(root.pid,root);
  }
  let changed=true;
  while(changed){
    changed=false;
    for(const row of rows){
      const parent=selected.get(row.ppid);
      if(!parent||selected.has(row.pid))continue;
      if(!validBirth(row.birth))throw new Error('Unmeasurable Windows child birth: '+row.pid);
      if(row.birth<parent.birth)continue;
      selected.set(row.pid,row);changed=true;
    }
  }
  for(const row of selected.values())owned.set(row.pid,identity(row));
  return [...selected.values()];
}

/** Xvfb allocates and reports a free display only after its server is ready. */
export async function startXvfb({screen='1600x1000x24',timeoutMs=10000,executable='Xvfb'}={}) {
  const child=spawn(executable,['-displayfd','3','-screen','0',screen,'-nolisten','tcp'],{stdio:['ignore','ignore','pipe','pipe']});
  let stderr='';child.stderr.on('data',chunk=>stderr=(stderr+chunk).slice(-8000));
  const stopped=new Promise(resolve=>child.once('close',resolve));
  const stop=async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),2000);try{await stopped;}finally{clearTimeout(timer);}}};
  try {
    const display=await new Promise((resolve,reject)=>{
      let ready='';const cleanup=()=>{clearTimeout(timer);child.off('error',failed);child.off('exit',exited);child.stdio[3].off('data',data);};
      const fail=error=>{cleanup();reject(error);};
      const failed=error=>fail(new Error('Xvfb could not start: '+error.message));
      const exited=(code,signal)=>fail(new Error(`Xvfb exited before readiness (${code??signal}): ${stderr}`));
      const data=chunk=>{ready+=chunk;if(!ready.includes('\n'))return;const number=ready.trim();if(!/^\d+$/.test(number))return fail(new Error('Invalid Xvfb display: '+number));cleanup();resolve(':'+number);};
      const timer=setTimeout(()=>fail(new Error('Xvfb readiness timed out: '+stderr)),timeoutMs);
      child.once('error',failed);child.once('exit',exited);child.stdio[3].on('data',data);
    });
    return {process:child,display,stop};
  } catch(error) {await stop();throw error;}
}

/** Actual OS process measurements; Windows CPU is a delta of process CPU time,
 * never the lifetime kernel/user tick count presented as a percentage. */
export async function processTree(root) {
  const child=typeof root==='object'&&root!==null?root:null,rootPid=child?.pid??root;
  if(!rootPid)return[];
  let rows;
  if(process.platform==='win32') {
    const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',"Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime,Name,@{Name='Birth';Expression={if($_.CreationDate){$_.CreationDate.ToUniversalTime().ToString('o')}else{$null}}} | ConvertTo-Json -Compress"],{maxBuffer:8*1024*1024});
    const now=performance.now();
    const snapshot=JSON.parse(stdout);
    rows=(Array.isArray(snapshot)?snapshot:[snapshot]).map(p=>{
      const birth=p.Birth,key=`${p.ProcessId}:${birth}`;
      const ticks=Number(p.KernelModeTime)+Number(p.UserModeTime),last=previous.get(key);
      const cpu=last&&ticks>=last.ticks?100*(ticks-last.ticks)/10000/(now-last.time):null;
      previous.set(key,{ticks,time:now});
      return{pid:p.ProcessId,ppid:p.ParentProcessId,birth,rss:Number(p.WorkingSetSize)/1024,cpu,comm:p.Name};
    });
    // Recheck liveness after CIM returns: do not seed a reused PID after quit.
    const live=!child||(child.exitCode===null&&child.signalCode===null);
    if(child&&live&&!rows.some(row=>row.pid===rootPid))throw new Error('Live Windows root missing from process snapshot: '+rootPid);
    const births=child?childBirths:rootBirths,key=child??rootPid;
    if(!births.has(key)&&live){const candidate=rows.find(row=>row.pid===rootPid);if(candidate)births.set(key,candidate.birth);}
    return selectWindowsProcessTree(rows,rootPid,births.get(key),windowsTracked,live);
  } else {
    const {stdout}=await run('ps',['-eo','pid=,ppid=,rss=,%cpu=,comm=']);
    rows=stdout.trim().split('\n').map(line=>{const[pid,ppid,rss,cpu,...comm]=line.trim().split(/\s+/);return{pid:+pid,ppid:+ppid,rss:+rss,cpu:+cpu,comm:comm.join(' ')};});
  }
  const ids=new Set([rootPid]);let changed=true;
  while(changed){changed=false;for(const row of rows)if(ids.has(row.ppid)&&!ids.has(row.pid)){ids.add(row.pid);changed=true;}}
  const owned=rows.filter(row=>ids.has(row.pid)||tracked.get(row.pid)===row.comm);
  for(const row of owned)tracked.set(row.pid,row.comm);
  return owned;
}
