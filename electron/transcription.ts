import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { JobEvent, Transcript, TranscriptChunk, TranscriptWord, VoiceDictationResult } from '../src/shared/types';
import { atomicWrite, ensureDir, exists, writeJson, readJson, StorageService } from './storage';
import { documentTransaction } from './documents';
import { startProjectJob, type ProjectJob } from './ownership';
import { validateProject, validateSegment, validateTranscript, safePath, text } from './validation';
import { transcriptionRuntime, runtimePaths } from './transcriptionRuntime';
export { runtimePaths } from './transcriptionRuntime';
import { ffmpegPath, run, writeSrt, type EventSink } from './media';

const jobs = new Set<ProjectJob>();

export const TRANSCRIPTION_HELPER = String.raw`import argparse, json, os, sys, tempfile, time
import av

# faster-whisper 1.2.1 passes metadata_errors to av.open(), but PyAV 19
# removed that keyword because metadata now always uses UTF-8/surrogateescape.
# Keep the published faster-whisper release working on Python 3.14/PyAV 19.
if int(av.__version__.split('.')[0]) >= 19:
    _av_open = av.open
    def _av_open_compat(*args, **kwargs):
        kwargs.pop('metadata_errors', None)
        return _av_open(*args, **kwargs)
    av.open = _av_open_compat

from faster_whisper import WhisperModel

def atomic_json(target, value):
    folder = os.path.dirname(target)
    os.makedirs(folder, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix='.transcript-', suffix='.tmp', dir=folder)
    with os.fdopen(fd, 'w', encoding='utf-8') as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
        handle.flush(); os.fsync(handle.fileno())
    os.replace(temporary, target)

parser = argparse.ArgumentParser()
parser.add_argument('--input', required=True); parser.add_argument('--output', required=True)
parser.add_argument('--model', default='medium.en'); parser.add_argument('--device', default='auto')
parser.add_argument('--models', required=True)
parser.add_argument('--profile', choices=['timeline', 'dictation'], default='timeline')
parser.add_argument('--health-marker', default=''); parser.add_argument('--runtime-version', default='')
parser.add_argument('--qualify-cuda', action='store_true')
args = parser.parse_args()
device = args.device
if device == 'auto':
    try:
        import ctranslate2
        device = 'cuda' if ctranslate2.get_cuda_device_count() > 0 else 'cpu'
    except Exception: device = 'cpu'
def execute(device):
    compute = 'float16' if device == 'cuda' else 'int8'
    print(json.dumps({'event':'loading','model':args.model,'device':device}), flush=True)
    model = WhisperModel(args.model, device=device, compute_type=compute, download_root=args.models)
    segments, info = model.transcribe(args.input, word_timestamps=args.profile == 'timeline', vad_filter=not args.qualify_cuda, beam_size=1 if args.profile == 'dictation' else 5)
    if args.profile == 'dictation':
        text=[]
        for segment in segments:
            clean=segment.text.strip()
            if clean: text.append(clean)
            print(json.dumps({'event':'progress','time':float(segment.end),'text':clean}), flush=True)
        result={'text':' '.join(text).strip(),'language':info.language or 'unknown'}
        if device == 'cuda' and args.qualify_cuda and args.health_marker:
            atomic_json(args.health_marker, {'version':2,'runtimeVersion':args.runtime_version,'inferenceVerified':True,'verifiedAtUnix':time.time()})
        atomic_json(args.output, result)
        print(json.dumps({'event':'complete','language':result['language']}), flush=True)
        sys.exit(0)
    result = {'version':1,'language':info.language or 'unknown','source':'whisper','complete':False,'words':[],'chunks':[]}
    for i, segment in enumerate(segments):
        word_ids=[]
        for word in (segment.words or []):
            wid=f'w-{len(result["words"]):07d}'; word_ids.append(wid)
            result['words'].append({'id':wid,'text':word.word.strip(),'start':float(word.start),'end':float(word.end),'confidence':float(word.probability)})
        result['chunks'].append({'id':f'chunk-{i:06d}','text':segment.text.strip(),'start':float(segment.start),'end':float(segment.end),'wordIds':word_ids})
        if i % 5 == 0: atomic_json(args.output, result)
        print(json.dumps({'event':'progress','time':float(segment.end),'text':segment.text.strip()}), flush=True)
    result['complete']=True; atomic_json(args.output, result)
    print(json.dumps({'event':'complete','language':result['language'],'words':len(result['words'])}), flush=True)
try:
    execute(device)
except Exception:
    if args.device != 'auto' or device == 'cpu': raise
    print(json.dumps({'event':'fallback','device':'cpu','message':'CUDA failed; retrying on CPU'}), flush=True)
    execute('cpu')
`;

export async function transcriptionRuntimeReady(workspacePath:string):Promise<boolean> { return (await transcriptionRuntime.health(workspacePath)).ready; }
export async function setupRuntime(workspacePath:string,sink:EventSink):Promise<void> { return transcriptionRuntime.setup(workspacePath,TRANSCRIPTION_HELPER,sink); }
export async function setupCudaRuntime(workspacePath:string,sink:EventSink):Promise<void> { return transcriptionRuntime.setupCuda(workspacePath,TRANSCRIPTION_HELPER,sink); }

async function runFasterWhisper(input:{workspacePath:string;mediaPath:string;output:string;model:string;device:'auto'|'cuda'|'cpu';profile:'timeline'|'dictation';duration:number},job:ProjectJob):Promise<void> {
  const health=await transcriptionRuntime.health(input.workspacePath);if(!health.ready)throw new Error('Transcription runtime needs repair: '+health.diagnostic);
  const paths=health.paths; await atomicWrite(await safePath(input.workspacePath,paths.helper),TRANSCRIPTION_HELPER);
  let buffered='';
  const cpuOnly = process.platform === 'win32' && input.device === 'auto' && !health.cuda;
  const args=['--input',input.mediaPath,'--output',input.output,'--model',input.model,'--device',cpuOnly?'cpu':input.device];
  if(input.profile==='dictation')args.push('--profile','dictation');
  await transcriptionRuntime.run(input.workspacePath,args,{
    signal:job.controller.signal,maxOutputBytes:input.profile==='dictation'?8*1024*1024:64*1024*1024,onStdout:chunk=>{
      if(input.profile==='dictation')return;
      buffered+=chunk; const lines=buffered.split('\n'); buffered=lines.pop()??'';
      if(buffered.length>1_000_000)throw new Error('Malformed transcription progress.');
      for(const line of lines) { let data; try{data=JSON.parse(line);}catch{continue;}
        if(data.event==='loading')job.emit({type:'transcription',status:'progress',progress:0,message:`Loading ${String(data.model)} on ${String(data.device)}`});
        if(data.event==='fallback')job.emit({type:'transcription',status:'progress',message:String(data.message || 'CUDA failed; retrying on CPU')});
        if(data.event==='progress')job.emit({type:'transcription',status:'progress',progress:Math.min(.99,(data.time??0)/Math.max(.001,input.duration)),message:data.text});
      }
    }
  });
}

/** The previous authoritative transcript remains intact until a complete result passes validation. */
export async function commitTranscript(projectPath:string,transcript:Transcript,origin:'manual'|'inference'='manual'):Promise<void> {
  validateTranscript(transcript); if(!transcript.complete)throw new Error('Incomplete transcription was not committed.');
  await documentTransaction(projectPath,async()=>{
    validateProject(await readJson(await safePath(projectPath,path.join(projectPath,'project.json')),null));
    await new StorageService('').saveTranscript(projectPath,transcript,origin);
    await writeSrt(projectPath,transcript.chunks);
  });
}
export async function transcribe(input:{workspacePath:string;projectPath:string;mediaPath:string;model:string;device:'auto'|'cuda'|'cpu';duration:number},sink:EventSink):Promise<void> {
  const job=startProjectJob(input.projectPath,'transcription',sink); jobs.add(job);
  const output=await safePath(input.projectPath,path.join(input.projectPath,'cache','transcription',job.id+'.json'));
  try {
    await job.commit(async()=>{validateProject(await readJson(path.join(input.projectPath,'project.json'),null));await ensureDir(path.dirname(output));});
    job.emit({type:'transcription',status:'started',progress:0,message:'Loading '+input.model});
    await runFasterWhisper({...input,output,profile:'timeline'},job);
    const transcript=await readJson<Transcript|null>(output,null); validateTranscript(transcript);
    await job.commit(()=>commitTranscript(input.projectPath,transcript,'inference'));
    job.emit({type:'transcription',status:'complete',progress:1,message:transcript.words.length+' words transcribed. Previous transcript retained in .recovery; existing segment excerpts were preserved.'});
  } catch(error) { job.emit({type:'transcription',status:job.controller.signal.aborted?'cancelled':'failed',message:String(error)});throw error; }
  finally { jobs.delete(job);job.finish();await fs.rm(output,{force:true}).catch(()=>undefined); }
}
export async function transcribeVoiceNote(input:{workspacePath:string;projectPath:string;segmentId:string;audio:Uint8Array;extension:string;model:string;device:'auto'|'cuda'|'cpu';retain:boolean},sink:EventSink):Promise<VoiceDictationResult> {
  const job=startProjectJob(input.projectPath,'dictation',sink,input.segmentId); jobs.add(job); dictationSegments.set(job.id,input.segmentId);
  const extension=['webm','ogg','wav','m4a','mp4'].includes(input.extension)?input.extension:'webm';
  const folder=await safePath(input.projectPath,path.join(input.projectPath,'cache','temp'));
  const inputPath=path.join(folder,job.id+'.'+extension);const output=path.join(folder,job.id+'.json');
  try {
    await job.commit(async()=>{
      validateProject(await readJson(path.join(input.projectPath,'project.json'),null));
      validateSegment(await readJson(await safePath(input.projectPath,path.join(input.projectPath,'segments',input.segmentId,'segment.json')),null),input.segmentId);
      await ensureDir(folder);await fs.writeFile(inputPath,input.audio,{flag:'wx'});
    });
    job.emit({type:'dictation',status:'started',message:'Processing voice note locally'});
    await runFasterWhisper({workspacePath:input.workspacePath,mediaPath:inputPath,output,model:input.model,device:input.device,profile:'dictation',duration:1},job);
    const result=await readJson<VoiceDictationResult|null>(output,null);
    if(!result)throw new Error('Missing dictation result.');text(result.text,'dictation text');text(result.language,'language',100);
    await job.commit(async()=>{
      validateSegment(await readJson(path.join(input.projectPath,'segments',input.segmentId,'segment.json'),null),input.segmentId);
      if(input.retain) {
        const retained=await safePath(input.projectPath,path.join(input.projectPath,'segments',input.segmentId,'notes','audio',job.id+'.'+extension));
        await ensureDir(path.dirname(retained));await fs.rename(inputPath,retained);result.retainedPath=retained;
      }
    });
    job.emit({type:'dictation',status:'complete',progress:1,message:'Voice note ready',data:result});return result;
  } catch(error) {job.emit({type:'dictation',status:job.controller.signal.aborted?'cancelled':'failed',message:String(error)});throw error;}
  finally {dictationSegments.delete(job.id);jobs.delete(job);job.finish();await Promise.all([inputPath,output].map(file=>fs.rm(file,{force:true}).catch(()=>undefined)));}
}
export function cancelTranscription(projectPath:string,segmentId?:string):boolean {
  let cancelled=false;for(const job of jobs)if(job.projectPath===path.resolve(projectPath) && (segmentId ? job.id.startsWith('dictation-') && dictationSegments.get(job.id)===segmentId : job.id.startsWith('transcription-'))) {job.controller.abort();cancelled=true;}return cancelled;
}
const dictationSegments = new Map<string,string>();

function timestamp(value: string): number {
  const normalized = value.trim().replace(',', '.'); const parts = normalized.split(':').map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1]; return Number(parts[0]);
}

export function parseSubtitle(content: string, source: 'srt' | 'vtt' | 'embedded' = 'srt'): Transcript {
  const normalized = content.replace(/^WEBVTT[^\n]*\n/i, '').replace(/\r/g, '');
  const blocks = normalized.split(/\n{2,}/).map((block) => block.trim()).filter(Boolean); const chunks: TranscriptChunk[] = []; const words: TranscriptWord[] = [];
  for (const block of blocks) {
    const lines = block.split('\n'); const timingIndex = lines.findIndex((line) => line.includes('-->')); if (timingIndex < 0) continue;
    const [rawStart, rawEnd] = lines[timingIndex].split('-->').map((part) => part.trim().split(/\s+/)[0]); const start = timestamp(rawStart); const end = timestamp(rawEnd); const text = lines.slice(timingIndex + 1).join(' ').replace(/<[^>]+>/g, '').trim(); if (!text) continue;
    const tokens = text.split(/\s+/); const wordIds: string[] = []; const span = Math.max(.001, end - start);
    tokens.forEach((token, index) => { const id = `w-${String(words.length).padStart(7, '0')}`; wordIds.push(id); words.push({ id, text: token, start: start + span * index / tokens.length, end: start + span * (index + 1) / tokens.length }); });
    chunks.push({ id: `chunk-${String(chunks.length).padStart(6, '0')}`, text, start, end, wordIds });
  }
  return { version: 1, language: 'unknown', source, complete: true, words, chunks };
}

export async function importSubtitle(projectPath: string, subtitlePath: string): Promise<Transcript> {
  const source = path.extname(subtitlePath).toLowerCase() === '.vtt' ? 'vtt' : 'srt'; const transcript = parseSubtitle(await fs.readFile(subtitlePath, 'utf8'), source); if (!transcript.words.length) throw new Error('No timed subtitle cues were found.');
  await commitTranscript(projectPath,transcript); return transcript;
}

export async function importEmbeddedSubtitle(projectPath:string,mediaPath:string,streamIndex:number):Promise<Transcript> {
  const job=startProjectJob(projectPath,'transcription',()=>undefined);
  const ffmpeg=ffmpegPath();if(!ffmpeg)throw new Error('FFmpeg unavailable');
  const target=await safePath(projectPath,path.join(projectPath,'cache','transcription','embedded-'+randomUUID()+'.srt'));
  try {
    await job.commit(async()=>{validateProject(await readJson(path.join(projectPath,'project.json'),null));await ensureDir(path.dirname(target));});
    await run(ffmpeg,['-y','-i',mediaPath,'-map',`0:${streamIndex}`,target],{signal:job.controller.signal,timeoutMs:0});
    const transcript=parseSubtitle(await fs.readFile(target,'utf8'),'embedded');
    await job.commit(()=>commitTranscript(projectPath,transcript));return transcript;
  } finally {job.finish();await fs.rm(target,{force:true});}
}
