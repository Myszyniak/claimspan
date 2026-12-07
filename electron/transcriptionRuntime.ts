import path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { runProcess, type ProcessOptions } from './process';
import { readJson, atomicWrite, writeJson } from './documents';
import { safePath, identifier } from './validation';
import { serial } from './ownership';
import type { EventSink } from './media';
import { findWindowsResource, windowsTarget, windowsManifest } from './windowsPlatform';
import linuxManifest from '../src/shared/linuxTargets.json';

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
  env.PYTHONNOUSERSITE='1';
  delete env.PYTHONPATH;
  delete env.PYTHONHOME;
  const libRoot=path.join(paths.environment,'lib');
  const folders=await fs.readdir(libRoot).catch(()=>[] as string[]);
  const libs:string[]=[];
  for(const folder of folders.filter(x=>/^python\d+\.\d+$/.test(x))) {
    for(const name of ['cublas','cudnn','cuda_nvrtc']) {
      const lib=path.join(libRoot,folder,'site-packages','nvidia',name,'lib');
      if(await fs.stat(lib).then(x=>x.isDirectory()).catch(()=>false))libs.push(lib);
    }
  }
  if(libs.length)env.LD_LIBRARY_PATH=[...libs,process.env.LD_LIBRARY_PATH].filter(Boolean).join(path.delimiter);
  return env;
}
const cpuProbe = "import json,sys,platform,av,numpy,ctranslate2,faster_whisper,onnxruntime; from av.audio.resampler import AudioResampler; AudioResampler(format='s16',layout='mono',rate=16000); assert (3,10)<=sys.version_info[:2]<=(3,15 if sys.platform == 'linux' else 14), 'Unsupported Python version'; assert 'int8' in ctranslate2.get_supported_compute_types('cpu'); print(json.dumps({'cpu':True,'machine':platform.machine().lower(),'python':platform.python_version(),'onnx':onnxruntime.__version__,'onnxPath':onnxruntime.__file__}))";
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
const wheelInstallOptions={timeoutMs:0,maxOutputBytes:32*1024*1024};

async function installLinuxWheels(paths:RuntimePaths,lock:string,systemOnnx=false):Promise<void> {
  const requirements=findWindowsResource(path.join('third_party','transcription',lock));
  if(!requirements)throw new Error('The Linux package is missing '+lock+'.');
  const env=await runtimeEnvironment(paths);
  const args=['-I','-m','pip','--isolated','install','--disable-pip-version-check','--require-hashes','--only-binary=:all:','-r',requirements];
  if(systemOnnx)args.push('--no-deps');
  await runProcess(paths.python,args,{...wheelInstallOptions,env});
  await runProcess(paths.python,['-I','-m','pip','check'],{timeoutMs:30_000,maxOutputBytes:16*1024,env});
}

async function setupLinuxCpu(paths:RuntimePaths,progress:(message:string)=>void):Promise<void> {
  const env=await runtimeEnvironment(paths);
  const fedora=/^ID="?fedora"?$/m.test(await fs.readFile('/etc/os-release','utf8').catch(()=> ''));
  const systemPython=fedora?'/usr/bin/python3':'python3';
  const options={timeoutMs:120_000,maxOutputBytes:1024*1024,env};
  try {
    const version=(await runProcess(systemPython,['-I','-c',"import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')"],options)).stdout.trim();
    const systemOnnx=version==='3.15'&&fedora;
    if(systemOnnx) {
      const onnx=(await runProcess(systemPython,['-I','-c',"import onnxruntime; assert onnxruntime.__version__.split('.')[0] == '1' and int(onnxruntime.__version__.split('.')[1]) >= 14; print(onnxruntime.__file__)"],options)).stdout.trim();
      const owner=(await runProcess('/usr/bin/rpm',['-qf','--queryformat','%{NAME}',onnx],options)).stdout.trim();
      if(owner!=='python3-onnxruntime')throw new Error('Fedora system ONNX Runtime is not supplied by python3-onnxruntime.');
    } else if(!/^3\.1[0-4]$/.test(version)) {
      throw new Error('The system Python has no compatible CPU wheel set.');
    }
    const args=['-I','-m','venv'];
    if(systemOnnx)args.push('--system-site-packages');
    await runProcess(systemPython,[...args,paths.environment],options);
    progress(systemOnnx?'Installing CPU wheels with Fedora’s system ONNX Runtime':'Installing CPU wheels with system Python '+version);
    await installLinuxWheels(paths,systemOnnx?'requirements-fedora-3.15.lock':'requirements-linux-'+version+'.lock',systemOnnx);
    await runProcess(paths.python,['-I','-c',cpuProbe],options);
    return;
  } catch(error) {
    const detail=error instanceof Error?error.message:String(error);
    progress('System Python setup unavailable: '+detail.split('\n')[0]);
    await fs.rm(paths.environment,{recursive:true,force:true});
  }
  const uv=findWindowsResource(path.join(linuxManifest.runtimeDirectory,'uv'));
  if(process.arch!=='x64'||!uv)throw new Error('The Linux x86-64 package is missing its managed Python bootstrap.');
  const version=linuxManifest.python.version;
  progress('Downloading the pinned CPython '+version+' runtime');
  const managed=managedRuntimeEnvironment(paths,{machine:'x86_64'},linuxManifest);
  managed.PYTHONNOUSERSITE='1';
  delete managed.PYTHONPATH;
  delete managed.PYTHONHOME;
  await runProcess(uv,['python','install',version,'--managed-python','--no-config'],{...wheelInstallOptions,env:managed});
  const python=(await runProcess(uv,['python','find',version,'--managed-python','--no-config'],{...options,env:managed})).stdout.trim();
  await runProcess(python,['-I','-m','venv',paths.environment],options);
  await installLinuxWheels(paths,'requirements-linux-'+version.split('.').slice(0,2).join('.')+'.lock');
}

async function healthPaths(paths:RuntimePaths):Promise<RuntimeHealth> {
  if(process.platform!=='linux' && process.platform!=='win32')return {ready:false,cpu:false,cuda:false,paths,diagnostic:'This transcription backend is available only on Linux and Windows.'};
  try {
    const env=await runtimeEnvironment(paths);
    // A newly installed Windows environment can spend extra time loading and scanning native wheels.
    const timeoutMs = process.platform === 'win32' ? 120_000 : 30_000;
    const probe=await runProcess(paths.python,['-c',cpuProbe],{timeoutMs,maxOutputBytes:64*1024,env});
    const report=JSON.parse(probe.stdout) as {cpu:boolean;machine:string;python:string;onnx:string;onnxPath:string};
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
      : 'Python '+report.python+' CPU int8 ready. ONNX Runtime '+report.onnx+' at '+report.onnxPath+'. '+(cuda?'CUDA imports healthy.':'CUDA is unavailable; select CPU or Auto.');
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
      } else await setupLinuxCpu(paths,message=>sink({id,type:'runtime',status:'progress',message}));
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
    if(!['linux','win32'].includes(process.platform)||process.arch!=='x64')throw new Error('Optional CUDA acceleration requires Linux or Windows x64.');
    const id='cuda-'+randomUUID(),paths=await activePaths(workspace),target=windowsTarget();
    const cpu=await healthPaths(paths);
    if(!cpu.ready)throw new Error('Set up the CPU transcription runtime before optional CUDA acceleration. '+cpu.diagnostic);
    sink({id,type:'runtime',status:'started',message:'Checking for a usable NVIDIA CUDA device'});
    const marker=path.join(paths.root,'cuda-health.json');
    const probe=path.join(paths.root,'.cuda-probe-'+randomUUID()+'.wav');
    const output=path.join(paths.root,'.cuda-probe-'+randomUUID()+'.json');
    try {
      const device=await runProcess('nvidia-smi',['-L'],{timeoutMs:10_000,maxOutputBytes:64*1024});
      if(!/GPU\s+\d+:/i.test(device.stdout))throw new Error('No usable NVIDIA CUDA device was reported.');
      sink({id,type:'runtime',status:'progress',message:'Installing runtime-local CUDA 12, cuBLAS and cuDNN 9 components'});
      if(target) {
        const uv=findWindowsResource(path.join(target.runtimeDirectory,'uv.exe'));
        const requirements=findWindowsResource(target.cudaRequirements);
        if(!uv||!requirements)throw new Error('The package is missing its controlled optional CUDA lock.');
        await runProcess(uv,['pip','install','--python',paths.python,'--requirements',requirements,'--require-hashes','--only-binary',':all:','--strict','--no-config'],{...wheelInstallOptions,env:managedRuntimeEnvironment(paths,target,windowsManifest)});
      } else await installLinuxWheels(paths,'requirements-linux-cuda.lock');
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
