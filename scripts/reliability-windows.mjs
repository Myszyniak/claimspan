// Linux host driver; each native run uses a fresh guest app/profile/workspace.
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {promises as fs} from 'node:fs';
import {createHash} from 'node:crypto';
const source=process.env.CLAIMSPAN_WINDOWS_SOURCE||'Z:\\claimspan';
const output=process.argv[2];
const suite=process.argv[3]||'ui';
if(!['ui','unit','pdf','local-ai','matrix','full','faults','soak','chat','exports','ollama-live','package','stateful','codecs','installer','large-canvas','transcription-cpu','media-live'].includes(suite))throw new Error('Unknown suite');
if(!output||path.isAbsolute(output)||output.split(/[\\/]/).includes('..'))throw new Error('Provide an output path relative to the authoritative source tree');
const domain=process.env.CLAIMSPAN_WINDOWS_VM||'win11';
if(!['package','installer'].includes(suite)){
  async function manifestFile(relative,files){
    const stat=await fs.lstat(relative);
    if(stat.isSymbolicLink())throw new Error('Unexpected native-source symlink '+relative);
    if(stat.isDirectory()){for(const name of await fs.readdir(relative))await manifestFile(path.join(relative,name),files);}
    else if(stat.isFile())files.push({path:relative.split(path.sep).join('/'),bytes:stat.size,sha256:createHash('sha256').update(await fs.readFile(relative)).digest('hex')});
  }
  const files=[],applicationFiles=[],applicationEntries=['package.json','dist','dist-electron',...(suite==='unit'?['src','electron','scripts']:[])];
  for(const entry of applicationEntries)await manifestFile(entry,applicationFiles);
  await manifestFile('third_party/ffmpeg/win32-x64',files);
  if(!files.some(file=>file.path.endsWith('/ffmpeg.exe'))||!files.some(file=>file.path.endsWith('/ffprobe.exe')))throw new Error('Missing native FFmpeg executables');
  await fs.mkdir(output,{recursive:true});
  await fs.writeFile(path.join(output,'app-checksums.json'),JSON.stringify({files:applicationFiles},null,2),{flag:'wx'});
  await fs.writeFile(path.join(output,'ffmpeg-checksums.json'),JSON.stringify({files},null,2),{flag:'wx'});
}
if(suite==='media-live'){
  const selected=process.env.CLAIMSPAN_WINDOWS_MEDIA_INPUTS;
  if(!selected)throw new Error('Set CLAIMSPAN_WINDOWS_MEDIA_INPUTS to an explicit host JSON input manifest');
  const input=JSON.parse(await fs.readFile(selected,'utf8'));
  for(const key of ['nativePython','nativeTinyEnModel'])if(typeof input[key]!=='string'||!/^C:\\/i.test(input[key])||input[key].split(/[\\/]/).includes('..'))throw new Error(key+' must name an already qualified native C: runtime/model path');
  const relative=value=>{
    if(typeof value!=='string'||!value||path.isAbsolute(value)||value.includes('\\')||value.split('/').some(part=>part==='..'||part==='.'||!part))throw new Error('Expected safe source-relative input path');
    return value;
  };
  const fixtureDirectory=relative(input.fixtureDirectory),tinyModelDirectory=relative(input.tinyModelDirectory),files=[];
  async function add(sourcePath,target){
    relative(sourcePath);relative(target);
    const resolved=path.resolve(sourcePath),real=await fs.realpath(resolved);
    if(real!==resolved)throw new Error('Media inputs must be regular non-symlink files: '+sourcePath);
    const stat=await fs.stat(real);if(!stat.isFile())throw new Error('Expected input file: '+sourcePath);
    files.push({source:sourcePath,target,bytes:stat.size,sha256:createHash('sha256').update(await fs.readFile(real)).digest('hex')});
  }
  const speech=JSON.parse(await fs.readFile(fixtureDirectory+'/manifest.json','utf8'));
  if(!Array.isArray(speech)||speech.length!==3||speech.map(item=>item.language).sort().join(',')!=='de,en,es')throw new Error('Expected complete portable en/es/de speech manifest');
  await add(fixtureDirectory+'/manifest.json','fixtures/manifest.json');
  for(const item of speech){
    if(typeof item.file!=='string'||path.basename(item.file)!==item.file||item.file.includes('\\'))throw new Error('Speech file must be a basename');
    await add(fixtureDirectory+'/'+item.file,'fixtures/'+item.file);
    if(files.at(-1).sha256!==item.sha256)throw new Error('Portable speech source hash mismatch: '+item.file);
  }
  for(const name of ['config.json','model.bin','tokenizer.json','vocabulary.txt'])await add(tinyModelDirectory+'/'+name,'model-tiny/'+name);
  await add('scripts/reliability-media-live.mjs','runner/reliability-media-live.mjs');
  await fs.mkdir(output,{recursive:true});
  const manifest={version:1,nativePython:input.nativePython,nativeTinyEnModel:input.nativeTinyEnModel,files,createdAt:new Date().toISOString(),seeded:true,freshRuntimeSetup:false};
  await fs.writeFile(path.join(output,'media-inputs.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
  if(process.env.CLAIMSPAN_WINDOWS_PREPARE_ONLY==='1'){console.log(JSON.stringify({output,mode:'media-live-inputs-prepared-only',files:files.length,guestStarted:false}));process.exit(0);}
}
if(suite==='package'){
  const entries=['package.json','package-lock.json','index.html','tsconfig.json','tsconfig.electron.json','vite.config.ts','LICENSE','THIRD_PARTY_NOTICES.md','src','electron','scripts','build','public','third_party'],files=[];
  async function hash(relative){const stat=await fs.lstat(relative);if(stat.isSymbolicLink())throw new Error('Unexpected source symlink '+relative);if(stat.isDirectory()){for(const name of await fs.readdir(relative))await hash(path.join(relative,name));}else files.push({path:relative.split(path.sep).join('/'),sha256:createHash('sha256').update(await fs.readFile(relative)).digest('hex')});}
  for(const entry of entries)await hash(entry);
  await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,'source-checksums.json'),JSON.stringify({entries,files},null,2));
}
function agent(payload){const value=JSON.parse(execFileSync('virsh',['-c','qemu:///system','qemu-agent-command',domain,JSON.stringify(payload)],{encoding:'utf8'}));if(value.error)throw new Error(JSON.stringify(value.error));return value.return;}
if(suite==='installer'){
  const directory=process.env.CLAIMSPAN_WINDOWS_CANDIDATE_DIRECTORY;
  if(!directory||path.isAbsolute(directory)||directory.split(/[\\/]/).includes('..'))throw new Error('Select the exact relative candidate package directory');
  const items=[{name:'old-setup.exe',path:'release/windows/0.6.30/claimspan-windows-0.6.30-x64-setup.exe'},{name:'candidate-setup.exe',path:directory+'/claimspan-windows-0.6.31-x64-setup.exe',buildResult:directory+'/result.json'}];
  for(const item of items)item.sha256=createHash('sha256').update(await fs.readFile(item.path)).digest('hex');
  await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,'installer-checksums.json'),JSON.stringify(items,null,2));
}
const launched=agent({execute:'guest-exec',arguments:{path:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',arg:['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',source+'\\scripts\\reliability-windows.ps1','-Source',source,'-Output',source+'\\'+output.replaceAll('/','\\'),'-Suite',suite],'capture-output':true}});
console.log(JSON.stringify({guestPid:launched.pid,output}));
for(;;){
  const status=agent({execute:'guest-exec-status',arguments:{pid:launched.pid}});
  if(status.exited){
    const log={...status,stdout:Buffer.from(status['out-data']||'','base64').toString(),stderr:Buffer.from(status['err-data']||'','base64').toString()};delete log['out-data'];delete log['err-data'];
    await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,'guest-execution.json'),JSON.stringify(log,null,2));
    console.log(JSON.stringify({...log,stdout:log.stdout.slice(-8000)}));process.exitCode=status.exitcode;break;
  }
  await new Promise(r=>setTimeout(r,2000));
}
