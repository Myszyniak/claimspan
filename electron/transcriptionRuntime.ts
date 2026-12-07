import path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { runProcess, type ProcessOptions } from './process';
import { readJson, atomicWrite, writeJson } from './documents';
import { safePath, identifier } from './validation';
import { serial } from './ownership';
import type { EventSink } from './media';
import { findWindowsResource, windowsTarget, windowsManifest } from './windowsPlatform';

export interface RuntimePaths { root: string; python: string; helper: string; models: string; environment: string }
export interface RuntimeHealth {
  ready: boolean; cpu: boolean; cuda: boolean; diagnostic: string; paths: RuntimePaths;
  backend?: 'faster-whisper-cpu'; accelerated?: boolean; architecture?: string; cudaComponents?: boolean;
}
export interface TranscriptionRuntime {
  health(workspace: string): Promise<RuntimeHealth>;
  setup(workspace: string, helper: string, sink: EventSink): Promise<void>;
  setupCuda(workspace: string, helper: string, sink: EventSink): Promise<void>;
  run(workspace: string, args: string[], options: ProcessOptions): Promise<{stdout:string;stderr:string}>;
}
export function runtimePaths(workspace: string, version?: string, platform = process.platform): RuntimePaths {
  const root = path.join(workspace,'.claimspan','runtime','transcription');
  const environment = version ? path.join(root,'versions',version) : path.join(root,'venv');
  return { root, environment, python: path.join(environment,platform === 'win32' ? 'Scripts' : 'bin',platform === 'win32' ? 'python.exe' : 'python'), helper: path.join(root,'transcribe.py'), models:path.join(root,'models') };
}
async function activePaths(workspace:string):Promise<RuntimePaths> {
  const base=runtimePaths(workspace);
  const active=await readJson<{version:string}|null>(await safePath(base.root,path.join(base.root,'active.json')),null);
  if(active)identifier(active.version,'runtime version');
  return runtimePaths(workspace,active?.version);
}
export async function runtimeEnvironment(paths:RuntimePaths):Promise<NodeJS.ProcessEnv> {
  const env:NodeJS.ProcessEnv={...process.env,HF_HOME:paths.models,HUGGINGFACE_HUB_CACHE:path.join(paths.models,'hub')};
  if(process.platform==='win32') {
    const bins=[
      path.join(paths.root,'cuda','bin'),
      path.join(paths.environment,'Lib','site-packages','nvidia','cublas','bin'),
      path.join(paths.environment,'Lib','site-packages','nvidia','cudnn','bin'),
      path.join(paths.environment,'Lib','site-packages','nvidia','cuda_nvrtc','bin')
    ];
    const existing:string[]=[];
    for(const folder of bins)if(await fs.stat(folder).then(x=>x.isDirectory()).catch(()=>false))existing.push(folder);
    if(existing.length)env.PATH=[...existing,process.env.PATH??process.env.Path].filter(Boolean).join(path.delimiter);
    return env;
  }
  const libRoot=path.join(paths.environment,'lib');
  const folders=await fs.readdir(libRoot).catch(()=>[] as string[]);
  const libs:string[]=[];
  for(const folder of folders.filter(x=>/^python\d+\.\d+$/.test(x))) {
    for(const name of ['cublas','cudnn']) {
      const lib=path.join(libRoot,folder,'site-packages','nvidia',name,'lib');
      if(await fs.stat(lib).then(x=>x.isDirectory()).catch(()=>false))libs.push(lib);
    }
  }
  if(libs.length)env.LD_LIBRARY_PATH=[...libs,process.env.LD_LIBRARY_PATH].filter(Boolean).join(path.delimiter);
  return env;
}
const cpuProbe = "import json,sys,platform,av,numpy,ctranslate2,faster_whisper; from av.audio.resampler import AudioResampler; AudioResampler(format='s16',layout='mono',rate=16000); assert (3,10)<=sys.version_info[:2]<=(3,14), 'Supported Python versions: 3.10 through 3.14'; assert 'int8' in ctranslate2.get_supported_compute_types('cpu'); print(json.dumps({'cpu':True,'machine':platform.machine().lower(),'python':platform.python_version()}))";
interface CudaHealthMarker { version?: number; runtimeVersion?: string; inferenceVerified?: boolean }
function verifiedCuda(marker: CudaHealthMarker | null, environment: string): boolean {
  return marker?.version === 2 && marker.inferenceVerified === true && marker.runtimeVersion === path.basename(environment);
}
function normalMachine(value:string):string { return value === 'aarch64' ? 'arm64' : value === 'amd64' ? 'x86_64' : value; }
type ManagedTarget = { machine:string };
type ManagedManifest = { python:{ version:string; build:string } };
export function managedRuntimeEnvironment(paths:RuntimePaths,target:ManagedTarget|null=windowsTarget(),manifest:ManagedManifest=windowsManifest):NodeJS.ProcessEnv {
  if(!target)return {...process.env};
  return {
    ...process.env,
    UV_CACHE_DIR:path.join(paths.root,'uv-cache'),
    UV_PYTHON_INSTALL_DIR:path.join(paths.root,'python'),
    UV_PYTHON_BIN_DIR:path.join(paths.root,'python-bin'),
    UV_PYTHON_ARCH:target.machine === 'arm64' ? 'aarch64' : 'x86_64',
    UV_PYTHON_CPYTHON_BUILD:manifest.python.build,
    UV_LINK_MODE:'copy'
  };
}
async function healthPaths(paths:RuntimePaths):Promise<RuntimeHealth> {
  if(process.platform!=='linux' && process.platform!=='win32')return {ready:false,cpu:false,cuda:false,paths,diagnostic:'This transcription backend is available only on Linux and Windows.'};
  try {
    const env=await runtimeEnvironment(paths);
    // A newly installed Windows environment can spend extra time loading and scanning native wheels.
    const timeoutMs = process.platform === 'win32' ? 120_000 : 30_000;
    const probe=await runProcess(paths.python,['-c',cpuProbe],{timeoutMs,maxOutputBytes:64*1024,env});
    const report=JSON.parse(probe.stdout) as {cpu:boolean;machine:string;python:string};
    const target=windowsTarget();
    if(target && normalMachine(report.machine)!==normalMachine(target.machine))throw new Error('Managed Python architecture '+report.machine+' does not match '+target.machine+'; Rosetta runtimes are refused.');
    let cuda=false;
    const cudaComponents=process.platform==='win32' && (await Promise.all([
      path.join(paths.environment,'Lib','site-packages','nvidia','cublas','bin'),
      path.join(paths.environment,'Lib','site-packages','nvidia','cudnn','bin')
    ].map(folder=>fs.stat(folder).then(x=>x.isDirectory()).catch(()=>false)))).every(Boolean);
    if(process.platform==='linux')try { const result=await runProcess(paths.python,['-c',"import ctranslate2; print('READY' if ctranslate2.get_cuda_device_count()>0 and 'float16' in ctranslate2.get_supported_compute_types('cuda') else 'UNAVAILABLE')"],{timeoutMs:5000,maxOutputBytes:8192,env}); cuda=result.stdout.trim()==='READY'; } catch { /* CPU availability is independent. */ }
    if(process.platform==='win32')try {
      const marker=await readJson<CudaHealthMarker|null>(path.join(paths.root,'cuda-health.json'),null);
      if(verifiedCuda(marker,paths.environment)) {
        const result=await runProcess(paths.python,['-c',"import ctranslate2; print('READY' if ctranslate2.get_cuda_device_count()>0 and 'float16' in ctranslate2.get_supported_compute_types('cuda') else 'UNAVAILABLE')"],{timeoutMs:5000,maxOutputBytes:8192,env});
        cuda=result.stdout.trim()==='READY';
      }
    } catch { /* An optional GPU failure never disables CPU transcription. */ }
    const diagnostic=process.platform==='win32'
      ? 'Native Windows '+report.machine+' Python '+report.python+' CPU int8 runtime ready.'+(cuda?' CUDA passed real inference health.':cudaComponents?' CUDA components are installed but real GPU inference is not qualified; CPU fallback is active.':' CUDA is unavailable or has not passed real inference; CPU fallback is active.')
      : cuda?'CPU and CUDA imports healthy.':'CPU ready. CUDA is unavailable; select CPU or Auto.';
    return {ready:true,cpu:true,cuda,paths,diagnostic,backend:'faster-whisper-cpu',accelerated:cuda,architecture:report.machine,cudaComponents};
  } catch(error) {
    const detail=error instanceof Error?error.message:String(error);
    const diagnostic=process.platform==='win32'&&/dll|dynamic link|module could not be found/i.test(detail)
      ? 'A required Windows native runtime could not load. Install the Microsoft Visual C++ 2015-2022 Redistributable (x64), then repair transcription. '+detail
      : detail;
    return {ready:false,cpu:false,cuda:false,paths,diagnostic};
  }
}
export const transcriptionRuntime:TranscriptionRuntime = {
  async health(workspace) { try { return await healthPaths(await activePaths(workspace)); } catch(error) { return {ready:false,cpu:false,cuda:false,paths:runtimePaths(workspace),diagnostic:String(error)}; } },
  setup(workspace,helper,sink) { return serial('runtime:'+path.resolve(workspace),async()=>{
    if(process.platform!=='linux' && process.platform!=='win32')throw new Error('Transcription setup is available only on Linux and Windows.');
    const id='runtime-'+randomUUID(); const paths=runtimePaths(workspace,randomUUID());
    await safePath(workspace,paths.environment); await fs.mkdir(path.dirname(paths.environment),{recursive:true});
    sink({id,type:'runtime',status:'started',message:'Preparing an isolated transcription runtime'});
    try {
      if(process.platform==='win32') {
        const target=windowsTarget(); if(!target)throw new Error('Unsupported Windows architecture: '+process.arch+'.');
        const uv=findWindowsResource(path.join(target.runtimeDirectory,'uv.exe'));
        const requirements=findWindowsResource(target.requirements);
        if(!uv||!requirements)throw new Error('The '+target.key+' package is missing its controlled runtime resources. Rebuild this architecture with npm run prepare:windows.');
        const env=managedRuntimeEnvironment(paths,target,windowsManifest);
        await runProcess(uv,['python','install',windowsManifest.python.version,'--install-dir',env.UV_PYTHON_INSTALL_DIR!,'--managed-python','--no-config'],{timeoutMs:0,maxOutputBytes:16*1024*1024,env});
        await runProcess(uv,['venv',paths.environment,'--python',windowsManifest.python.version,'--managed-python','--no-project','--no-config'],{timeoutMs:120_000,maxOutputBytes:4*1024*1024,env});
        await runProcess(uv,['pip','install','--python',paths.python,'--requirements',requirements,'--require-hashes','--only-binary',':all:','--strict','--no-config'],{timeoutMs:0,maxOutputBytes:32*1024*1024,env});
      } else {
        await runProcess('python3',['-m','venv',paths.environment],{timeoutMs:120_000,maxOutputBytes:1024*1024});
        await runProcess(paths.python,['-m','pip','install','--upgrade','pip','faster-whisper==1.2.1'],{timeoutMs:0,maxOutputBytes:16*1024*1024});
        try {
          await runProcess('nvidia-smi',['-L'],{timeoutMs:5000,maxOutputBytes:8192});
          await runProcess(paths.python,['-m','pip','install','nvidia-cublas-cu12','nvidia-cudnn-cu12==9.*'],{timeoutMs:0,maxOutputBytes:16*1024*1024});
        } catch { sink({id,type:'runtime',status:'progress',message:'CUDA setup unavailable; validating CPU transcription'}); }
      }
      const health=await healthPaths(paths);
      if(!health.ready)throw new Error(health.diagnostic);
      await atomicWrite(paths.helper,helper);
      // Venv paths contain absolute shebangs: keep its installation path fixed, promote only the pointer.
      await writeJson(path.join(paths.root,'active.json'),{version:path.basename(paths.environment)});
      sink({id,type:'runtime',status:'complete',progress:1,message:health.diagnostic});
    } catch(error) {
      await fs.rm(paths.environment,{recursive:true,force:true});
      sink({id,type:'runtime',status:'failed',message:String(error)}); throw error;
    }
  }); },
  setupCuda(workspace,helper,sink) { return serial('runtime:'+path.resolve(workspace),async()=>{
    if(process.platform!=='win32'||process.arch!=='x64')throw new Error('Optional CUDA acceleration is supported only on Windows x64.');
    const id='cuda-'+randomUUID(),paths=await activePaths(workspace),target=windowsTarget();
    if(!target)throw new Error('Unsupported Windows architecture: '+process.arch+'.');
    const cpu=await healthPaths(paths);
    if(!cpu.ready)throw new Error('Set up the CPU transcription runtime before optional CUDA acceleration. '+cpu.diagnostic);
    sink({id,type:'runtime',status:'started',message:'Checking for a usable NVIDIA CUDA device'});
    const marker=path.join(paths.root,'cuda-health.json');
    const probe=path.join(paths.root,'.cuda-probe-'+randomUUID()+'.wav');
    const output=path.join(paths.root,'.cuda-probe-'+randomUUID()+'.json');
    try {
      const device=await runProcess('nvidia-smi',['-L'],{timeoutMs:10_000,maxOutputBytes:64*1024});
      if(!/GPU\s+\d+:/i.test(device.stdout))throw new Error('No usable NVIDIA CUDA device was reported.');
      const uv=findWindowsResource(path.join(target.runtimeDirectory,'uv.exe'));
      const requirements=findWindowsResource(target.cudaRequirements);
      if(!uv||!requirements)throw new Error('The package is missing its controlled optional CUDA lock.');
      sink({id,type:'runtime',status:'progress',message:'Installing runtime-local CUDA 12, cuBLAS and cuDNN 9 components'});
      await runProcess(uv,['pip','install','--python',paths.python,'--requirements',requirements,'--require-hashes','--only-binary',':all:','--strict','--no-config'],{timeoutMs:0,maxOutputBytes:32*1024*1024,env:managedRuntimeEnvironment(paths,target,windowsManifest)});
      const env=await runtimeEnvironment(paths);
      const availability=await runProcess(paths.python,['-c',"import ctranslate2; print('READY' if ctranslate2.get_cuda_device_count()>0 and 'float16' in ctranslate2.get_supported_compute_types('cuda') else 'UNAVAILABLE')"],{timeoutMs:30_000,maxOutputBytes:8192,env});
      if(availability.stdout.trim()!=='READY')throw new Error('CTranslate2 did not expose a compatible CUDA device.');
      await atomicWrite(paths.helper,helper);
      await fs.mkdir(paths.models,{recursive:true});
      await fs.rm(marker,{force:true});
      const samples=16_000,pcm=Buffer.alloc(samples*2),header=Buffer.alloc(44);
      header.write('RIFF',0);header.writeUInt32LE(36+pcm.length,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);header.writeUInt32LE(16_000,24);header.writeUInt32LE(32_000,28);header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(pcm.length,40);
      for(let index=0;index<samples;index++)pcm.writeInt16LE(Math.round(Math.sin(index*2*Math.PI*440/16_000)*2000),index*2);
      await fs.writeFile(probe,Buffer.concat([header,pcm]),{flag:'wx'});
      sink({id,type:'runtime',status:'progress',message:'Qualifying CUDA with real local model inference'});
      await runProcess(paths.python,[paths.helper,'--input',probe,'--output',output,'--model','tiny.en','--device','cuda','--profile','dictation','--qualify-cuda','--health-marker',marker,'--runtime-version',path.basename(paths.environment),'--models',paths.models],{timeoutMs:0,maxOutputBytes:16*1024*1024,env});
      const qualified=await readJson<CudaHealthMarker|null>(marker,null);
      if(!verifiedCuda(qualified,paths.environment))throw new Error('CUDA inference did not produce a valid health marker.');
      const health=await healthPaths(paths);
      if(!health.cuda)throw new Error('CUDA inference completed but the qualified runtime did not remain healthy.');
      sink({id,type:'runtime',status:'complete',progress:1,message:'CUDA 12 acceleration passed real inference health.'});
    } catch(error) {
      await fs.rm(marker,{force:true}).catch(()=>undefined);
      const message='Optional CUDA setup failed; CPU int8 transcription remains available. '+(error instanceof Error?error.message:String(error));
      sink({id,type:'runtime',status:'failed',message});throw new Error(message);
    } finally {
      await Promise.all([probe,output].map(file=>fs.rm(file,{force:true}).catch(()=>undefined)));
    }
  }); },
  async run(workspace,args,options) {
    const health=await this.health(workspace); if(!health.ready)throw new Error('Transcription runtime needs repair: '+health.diagnostic);
    const paths=health.paths;
    await fs.mkdir(paths.models,{recursive:true});
    return runProcess(paths.python,[paths.helper,...args,'--models',paths.models],{...options,env:await runtimeEnvironment(paths),timeoutMs:0});
  }
};
