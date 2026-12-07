import path from 'node:path';
import { promises as fs } from 'node:fs';
import type { Preferences, Segment, SourceRecord } from '../src/shared/types';
import { readJson } from './documents';
import { array, enumeration, finite, identifier, inside, PROVIDERS, record, safePath, segmentId, text, validateEvidenceMatrix, validateLinks, validateProject, validateProviderConfig, validateResearchWorkspace, validateSegment, validateTranscript, providerEndpoint } from './validation';
import { APPLICATION_MENU_SECTIONS } from '../src/shared/menu';

const providers = PROVIDERS.filter(x => x !== 'none');
const bool = (x: unknown) => { if (typeof x !== 'boolean') throw new Error('Expected boolean.'); };
const str = (x: unknown) => text(x, 'text');
const file = (x: unknown) => { text(x, 'path', 32768, false); if (!path.isAbsolute(x)) throw new Error('Expected absolute path.'); };
const model = (x: unknown) => { if (x !== undefined) text(x, 'model', 200); };
const localModel = (x: unknown) => { text(x, 'local model', 200, false); if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*(?::[A-Za-z0-9][A-Za-z0-9._-]*)?$/.test(x as string)) throw new Error('Invalid local model identifier.'); };
function shape(value: unknown, fields: Record<string, (x: any) => void>, optional: string[] = []) {
  const object = record(value);
  if (Object.keys(object).some(key => !(key in fields))) throw new Error('Unexpected request field.');
  for (const [key, check] of Object.entries(fields)) if (!optional.includes(key) || object[key] !== undefined) check(object[key]);
}
function exportOptions(x: unknown) { shape(x, { exportType: x => enumeration(x, ['research', 'portable'], 'export type'), includeClips: bool, includeAttachedSources: bool }); }
const taxonomyColor = (x: unknown) => { text(x, 'taxonomy color', 7, false); if (!/^#[0-9a-f]{6}$/i.test(x)) throw new Error('Invalid taxonomy color.'); };
const statusDefinition = (x: unknown) => shape(x, { id: x => text(x, 'status ID', 200, false), label: x => text(x, 'status name', 200, false), emoji: x => text(x, 'status emoji', 100, false), color: taxonomyColor });
const relationDefinition = (x: unknown) => shape(x, { id: x => text(x, 'connection type ID', 200, false), label: x => text(x, 'connection type name', 200, false), color: taxonomyColor });
function taxonomy(x: unknown) {
  shape(x, {
    statuses: value => { array(value, 'statuses', 200); value.forEach(statusDefinition); },
    relations: value => { array(value, 'connection types', 200); value.forEach(relationDefinition); },
    retiredStatuses: value => { array(value, 'retired statuses', 200); value.forEach(statusDefinition); },
    retiredRelations: value => { array(value, 'retired connection types', 200); value.forEach(relationDefinition); }
  }, ['retiredStatuses', 'retiredRelations']);
}
function preferences(x: unknown) {
  const contextOffset = (value: unknown) => { finite(value, 'context offset'); if ((value as number) < 0 || (value as number) > 86400) throw new Error('Invalid Context Lens offset.'); };
  shape(x, { theme: x => enumeration(x, ['dark','light'], 'theme'), transcriptionModel: x => { text(x,'model',100,false); if (!/^[a-zA-Z0-9._-]+$/.test(x)) throw new Error('Invalid transcription model.'); }, transcriptionDevice: x => enumeration(x,['auto','cuda','cpu'],'device'), voiceRecordingRetention: x => enumeration(x,['never','ask','always'],'retention'), autoCreateCodex: bool, autoCreateResearchChat: bool, contextLensDefaultEnabled: bool, contextLensDefaultBeforeSeconds: contextOffset, contextLensDefaultAfterSeconds: contextOffset, codexPath: str, claudePath: str, aiProviders: x => { for (const [key, config] of Object.entries(record(x))) { enumeration(key, providers, 'provider'); validateProviderConfig(config); } }, clipQuality: x => enumeration(x,['high','balanced','compact'],'quality'), taxonomy }, ['theme','transcriptionModel','transcriptionDevice','voiceRecordingRetention','autoCreateCodex','autoCreateResearchChat','contextLensDefaultEnabled','contextLensDefaultBeforeSeconds','contextLensDefaultAfterSeconds','codexPath','claudePath','aiProviders','clipQuality','taxonomy']);
}
const schemas: Record<string, Array<(x: any) => void>> = {};
const add = (names: string, validators: Array<(x: any) => void>) => names.split(' ').forEach(name => { schemas[name] = validators; });
add('preferences:get workspace:choose app:quit window:state window:close media:pick video:pick credentials:status ai:detect local-ai:status local-ai:runtime-page local-ai:runtime-start', []);
add('preferences:save', [preferences]);
add('app:flush-complete',[str,bool,str]);
add('transcription:cancel',[file,x=>{if(x!==undefined)segmentId(x);}]);
add('window:fullscreen', [bool]);
add('menu:popup', [x => enumeration(x, APPLICATION_MENU_SECTIONS, 'application menu section')]);
add('window:open-project', [file,x=>{if(x!==undefined)segmentId(x);}]);
add('workspace:use projects:list project:load project:close project:context-get project:context-open project:export-summary media:locate media:playback-failed video:locate media:proxy-rebuild cache:report cache:clear cache:rebuild cache:open transcript:pick-import transcription:ready transcription:setup transcription:setup-cuda project:import-choose', [file]);
add('project:create', [file, x => text(x,'project name',1000,false), str]);
add('project:delete', [file,file]);
add('project:save', [validateProject]);
add('project:history-restore', [file, x => shape(x, { project: validateProject, segments: x => { array(x,'segments',100000); x.forEach(s => validateSegment(s)); }, notes: x => { for(const [key,value] of Object.entries(record(x))) { segmentId(key); str(value); } }, links: validateLinks })]);
add('project:context-save', [file,str]);
add('project:save-as', [file]);
add('project:export-estimate project:export-archive', [file,exportOptions]);
add('project:import-preview', [file,file]);
add('project:import-archive', [file,file,x=>enumeration(x,['normal','copy'],'import mode')]);
add('archive:cancel job:cancel', [x=>text(x,'job ID',200,false)]);
add('media:import video:import', [file,file,x=>enumeration(x,['reference','copy'],'import kind')]);
add('media:playback-mode', [file,x=>enumeration(x,['auto','original','proxy'],'playback mode')]);
add('media:thumbnails', [file,x=>finite(x,'start'),x=>finite(x,'end')]);
add('transcript:import-embedded', [file,file,x=>{finite(x,'stream index',10000);if(!Number.isInteger(x))throw new Error('Invalid stream index.');}]);
add('transcript:save', [file,validateTranscript]);
add('transcript:delete', [file]);
const device = (x: unknown) => enumeration(x,['auto','cuda','cpu'],'device');
const transcriptionModel = (x: unknown) => { text(x,'model',100,false); if (!/^[a-zA-Z0-9._-]+$/.test(x)) throw new Error('Invalid model.'); };
add('transcription:start',[x=>shape(x,{workspacePath:file,projectPath:file,mediaPath:file,model:transcriptionModel,device,duration:x=>finite(x,'duration')})]);
add('dictation:transcribe',[x=>shape(x,{workspacePath:file,projectPath:file,segmentId,audio:x=>{if(!(x instanceof Uint8Array)||x.byteLength>128*1024*1024)throw new Error('Invalid voice recording.');},extension:x=>enumeration(x,['webm','ogg','wav','m4a','mp4'],'voice format'),model:transcriptionModel,device,retain:bool})]);
add('segment:save',[file,x=>validateSegment(x),x=>{if(x!==undefined)str(x);}]);
add('segment:notes',[file,segmentId,str]);
add('segment:delete segment:open-folder chat:history chat:cancel codex:history',[file,segmentId]);
add('links:save',[file,validateLinks]);
add('research:save',[file,validateResearchWorkspace]);
add('matrix:list',[file]);
add('matrix:create',[file,x=>text(x,'matrix name',1000,false),x=>text(x,'matrix description',100_000)]);
add('matrix:load matrix:delete',[file,identifier]);
add('matrix:save',[file,validateEvidenceMatrix]);
add('matrix:export-estimate',[file,identifier,x=>enumeration(x,['research','portable'],'Matrix export mode')]);
add('matrix:export',[file,identifier,x=>shape(x,{mode:x=>enumeration(x,['research','portable'],'Matrix export mode'),includeExternalAttachments:bool})]);
add('matrix:canvas-export',[file,identifier,x=>enumeration(x,['svg','png'],'Canvas image format'),x=>{if(typeof x==='string'){if(Buffer.byteLength(x,'utf8')>64*1024*1024)throw new Error('Canvas SVG is too large.');return;}if(!(x instanceof Uint8Array)||x.byteLength>512*1024*1024)throw new Error('Invalid Canvas image payload.');}]);
add('matrix:import',[file,x=>enumeration(x,['reuse','copy'],'Matrix import mode')]);
add('matrix:attachment-pick',[file]);
add('matrix:attachment-pick-folder',[file]);
add('matrix:attachment-register-drop',[file,x=>{array(x,'dropped attachment paths',1000);x.forEach(file);}]);
add('matrix:attachment-add',[file,identifier,x=>{array(x,'attachment import entries',10000);x.forEach(entry=>shape(entry,{path:file,x:x=>finite(x,'attachment x'),y:x=>finite(x,'attachment y')}));},x=>enumeration(x,['external','managed'],'attachment storage')]);
add('matrix:attachment-preview matrix:attachment-open matrix:attachment-reveal matrix:attachment-relocate matrix:attachment-remove',[file,identifier,identifier]);
add('report:export-pdf',[file,identifier]);
add('source:attach',[file,segmentId,bool]);
add('source:attach-files',[file,segmentId]);
add('source:preview',[file,segmentId,identifier]);
add('clip:export',[x=>shape(x,{projectPath:file,sourcePath:file,start:x=>finite(x,'start'),end:x=>finite(x,'end'),filename:x=>text(x,'filename',200,false),quality:x=>enumeration(x,['high','balanced','compact'],'quality'),segmentId},['sourcePath','segmentId'])]);
add('clip:delete',[file,file]);
add('credentials:set',[x=>enumeration(x,providers,'provider'),x=>text(x,'credential',16384)]);
add('credentials:delete',[x=>enumeration(x,providers,'provider')]);
add('ai:test ai:models',[x=>enumeration(x,providers,'provider'),validateProviderConfig,x=>{if(x!==undefined)text(x,'credential',16384);}]);
add('local-ai:model-install local-ai:model-delete',[localModel]);
add('local-ai:model-cancel',[x=>text(x,'job ID',200,false)]);
add('chat:set-provider',[file,segmentId,x=>enumeration(x,PROVIDERS,'provider'),model]);
add('chat:send',[x=>shape(x,{projectPath:file,segmentId,provider:x=>enumeration(x,PROVIDERS,'provider'),model,message:x=>text(x,'message',1_000_000,false)},['model'])]);
add('case-chat:send',[x=>shape(x,{projectPath:file,caseId:identifier,provider:x=>enumeration(x,PROVIDERS,'provider'),model,message:x=>text(x,'message',1_000_000,false)},['model'])]);
add('case-chat:cancel',[file,identifier]);
add('clipboard:write',[str]);
add('shell:open shell:reveal',[str]);
add('diagnostics:get',[x=>{if(x!==null)file(x);},str]);
export const ipcChannels = Object.keys(schemas);
export function validateRequest(channel: string, args: unknown[]): void {
  const validators = schemas[channel];
  if (!validators) throw new Error('Unsupported privileged operation.');
  if (args.length !== validators.length) throw new Error('Invalid request argument count.');
  validators.forEach((check,index)=>check(args[index]));
}
export function authorizeSender(sender: unknown, frame: unknown, expectedSender: unknown, mainFrame: unknown, url: string, expectedUrl: string): void {
  if (!expectedSender || sender !== expectedSender || !frame || frame !== mainFrame || url !== expectedUrl) throw new Error('IPC is restricted to the application main frame.');
}

/** Capabilities are issued by native dialogs, never by renderer-provided paths. */
export class IpcAuthority {
  workspace: string | null = null;
  private projects = new Set<string>();
  private files = new Set<string>();
  readonly jobs = new Set<string>();
  constructor(private readonly ownedProject?: string) {}
  async setWorkspace(root: string): Promise<string> {
    this.workspace = await fs.realpath(root); this.projects.clear(); return this.workspace;
  }
  knowsFile(file:string):boolean{return this.files.has(file);}
  async grantFile(file: string): Promise<string> { const canonical = await fs.realpath(file); this.files.add(canonical); return canonical; }
  async grantProject(root: string): Promise<void> {
    if (!this.workspace) throw new Error('Choose a workspace first.');
    const canonical = await fs.realpath(root);
    if (path.dirname(canonical) !== path.join(this.workspace,'projects')) throw new Error('Project is outside the approved workspace.');
    await safePath(this.workspace, canonical); this.projects.add(canonical);
  }
  private async project(root: string, opening = false): Promise<void> {
    if (!opening && this.ownedProject && root !== this.ownedProject) throw new Error('This window is assigned to another project.');
    if (!this.projects.has(root)) throw new Error('Open a project from the approved workspace.');
    await safePath(this.workspace!, root);
  }
  private async selected(file: string): Promise<void> { if (!this.files.has(await fs.realpath(file))) throw new Error('Choose this file using the native file picker first.'); }
  private async source(root: string, file: string): Promise<void> {
    const source = await readJson<SourceRecord|null>(path.join(root,'media/source.json'),null);
    if (!source || file !== source.path) throw new Error('Only the project original media may be used.');
  }
  async authorize(channel: string, args: any[], prefs: Preferences): Promise<void> {
    validateRequest(channel,args);
    const workspaceAt = ['workspace:use','projects:list','project:create','project:delete','project:import-choose','transcription:ready','transcription:setup','transcription:setup-cuda','matrix:list','matrix:create','matrix:load','matrix:save','matrix:delete','matrix:export-estimate','matrix:export','matrix:canvas-export','matrix:import','matrix:attachment-pick','matrix:attachment-pick-folder','matrix:attachment-register-drop','matrix:attachment-add','matrix:attachment-preview','matrix:attachment-open','matrix:attachment-reveal','matrix:attachment-relocate','matrix:attachment-remove'].includes(channel) ? 0 : ['project:import-preview','project:import-archive'].includes(channel) ? 1 : -1;
    if (workspaceAt >= 0 && args[workspaceAt] !== this.workspace) throw new Error('Workspace was not approved by a native dialog.');
    const projectScoped = (channel.startsWith('project:') && !['project:create','project:delete','project:save','project:import-choose','project:import-preview','project:import-archive'].includes(channel))
      || (/^(media|video|cache|segment|links|source|chat|case-chat|research|report|transcript):/.test(channel) && !['media:pick','video:pick','chat:send','case-chat:send'].includes(channel))
      || channel === 'clip:delete' || channel === 'codex:history' || channel === 'transcription:cancel';
    const projectAt = channel === 'window:open-project' ? 0 : projectScoped ? 0 : channel === 'project:delete' ? 1 : -1;
    if(projectAt>=0) await this.project(args[projectAt], channel === 'window:open-project');
    if(channel==='project:save') await this.project(args[0].path);
    if(['transcription:start','dictation:transcribe','clip:export','chat:send','case-chat:send'].includes(channel)) {
      await this.project(args[0].projectPath);
      if(args[0].workspacePath !== undefined && args[0].workspacePath !== this.workspace) throw new Error('Unapproved runtime workspace.');
      if(args[0].mediaPath) await this.source(args[0].projectPath,args[0].mediaPath);
      if(args[0].sourcePath) await this.source(args[0].projectPath,args[0].sourcePath);
      if(args[0].segmentId) {
        const segment = await readJson<Segment|null>(await safePath(args[0].projectPath,path.join(args[0].projectPath,'segments',args[0].segmentId,'segment.json')),null);
        validateSegment(segment,args[0].segmentId);
      }
    }
    if(channel==='project:history-restore' && args[1].project.path !== args[0]) throw new Error('Snapshot belongs to another project.');
    if(['media:import','video:import'].includes(channel)) await this.selected(args[1]);
    if(channel==='matrix:attachment-add') for(const entry of args[2]) await this.selected(entry.path);
    if(channel==='project:import-preview' || channel==='project:import-archive') await this.selected(args[0]);
    if(channel==='transcript:import-embedded') await this.source(args[0],args[1]);
    if(channel==='clip:delete') await safePath(args[0],args[1]);
    if(channel==='segment:save' || channel==='project:history-restore') {
      const segments: Segment[] = channel==='segment:save' ? [args[1]] : args[1].segments;
      for(const segment of segments) {
        for(const source of segment.sources) if(source.kind==='file' && source.value) {
          if(inside(args[0],source.value)) await safePath(args[0],source.value);
          else {
            const old=await readJson<Segment|null>(path.join(args[0],'segments',segment.id,'segment.json'),null);
            if(!old?.sources.some(x=>x.kind==='file' && x.value===source.value && x.linked)) await this.selected(source.value);
          }
        }
        for(const clip of segment.clips) if(clip.path) await safePath(args[0],clip.path);
      }
    }
    if(channel==='diagnostics:get' && args[0]!==null && args[0]!==this.workspace)throw new Error('Unapproved workspace.');
    if(['archive:cancel','job:cancel','local-ai:model-cancel'].includes(channel) && !this.jobs.has(args[0]))throw new Error('Unknown operation.');
    if(channel==='ai:test' || channel==='ai:models') {
      const configured=prefs.aiProviders[args[0] as keyof typeof prefs.aiProviders]??{};
      const executable=args[0]==='codex-cli'?prefs.codexPath:args[0]==='claude-code-cli'?prefs.claudePath:undefined;
      if(args[1].executable && args[1].executable!==executable)throw new Error('Save and approve this CLI executable in Settings first.');
      if(!args[2] && providerEndpoint(args[0],args[1])!==providerEndpoint(args[0],configured))throw new Error('Save and approve this endpoint before using a saved credential.');
    }
  }
}
