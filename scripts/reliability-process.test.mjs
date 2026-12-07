import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
const require=createRequire(import.meta.url),processes=require('../dist-electron/electron/process.js');
test('REM-015 application shutdown drains owned probes and raw catalog children, including stubborn processes',async()=>{
  const controllers=[],pending=[],pids=[];let raw;
  try{
    for(let i=0;i<3;i++){
      const controller=new AbortController();controllers.push(controller);let ready;
      const started=new Promise(r=>ready=r);
      const task=processes.runProcess(process.execPath,['-e',"process.on('SIGTERM',()=>{});process.stdout.write(String(process.pid)+'\\n');setInterval(()=>{},1000)"],{signal:controller.signal,timeoutMs:0,onStdout:text=>{pids.push(Number(text.trim()));ready();}});
      pending.push(task);task.catch(()=>{});await started;
    }
    raw=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});process.stdout.write(String(process.pid)+'\\n');setInterval(()=>{},1000)"],{stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});
    const started=new Promise(r=>raw.stdout.once('data',text=>{pids.push(Number(text.toString().trim()));r();}));
    assert.equal(typeof processes.trackProcess,'function');processes.trackProcess(raw);await started;
    const start=performance.now();await processes.shutdownProcesses();assert.ok(performance.now()-start<10000);
    assert.equal((await Promise.allSettled(pending)).filter(r=>r.status==='rejected').length,3);
    for(const pid of pids)assert.throws(()=>process.kill(pid,0),{code:'ESRCH'},`Owned PID ${pid} survived shutdown`);
    await assert.rejects(processes.runProcess(process.execPath,['--version']),/shutting down/i);
    assert.equal(typeof processes.resumeProcesses,'function');processes.resumeProcesses();
    assert.match((await processes.runProcess(process.execPath,['--version'])).stdout,/^v\d/,'A cancelled application shutdown must not permanently disable subprocesses');
  }finally{
    for(const controller of controllers)controller.abort();if(raw?.exitCode===null&&raw.signalCode===null){const exited=new Promise(r=>raw.once('exit',r));raw.kill('SIGKILL');await exited;}await Promise.allSettled(pending);
  }
});
