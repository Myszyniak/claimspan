import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import waitOn from 'wait-on';
const require=createRequire(import.meta.url);
const cwd=fileURLToPath(new URL('..',import.meta.url));
const children=[];
function stop(){for(const child of children)child.kill();}
process.on('SIGINT',stop);process.on('SIGTERM',stop);process.on('exit',stop);
const vite=spawn(process.execPath,[fileURLToPath(new URL('../node_modules/vite/bin/vite.js',import.meta.url))],{cwd,stdio:'inherit',shell:false});children.push(vite);
vite.on('error',error=>{console.error(error);process.exitCode=1;stop();});
try {await waitOn({resources:['http://127.0.0.1:5173'],timeout:30000});const electron=spawn(require('electron'),['.'],{cwd,stdio:'inherit',shell:false,env:{...process.env,VITE_DEV_SERVER_URL:'http://127.0.0.1:5173'}});children.push(electron);electron.on('exit',code=>{process.exitCode=code??1;stop();});electron.on('error',error=>{console.error(error);process.exitCode=1;stop();});}catch(error){console.error(error);process.exitCode=1;stop();}
