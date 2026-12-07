import assert from 'node:assert/strict';
import test from 'node:test';
import { promises as fs, createWriteStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';
const require=createRequire(import.meta.url);
const {validateResearchWorkspace}=require('../dist-electron/electron/validation.js');
const {renderEvidenceReport}=require('../dist-electron/electron/report.js');
const {StorageService}=require('../dist-electron/electron/storage.js');
const {emptyResearchWorkspace,researchEntityLabel}=require('../dist-electron/src/lib/researchWorkspace.js');
const {exportClaimspanProject,importClaimspanProject}=require('../dist-electron/electron/projectArchive.js');
const {ZipArchive}=require('archiver');
const invalid=[0,4,7,-1,1.5,'2','banana',null,{},['two'],true,NaN,Infinity];
const report=levels=>({id:'report-1',title:'Report Δ',subtitle:'Exact evidence',createdAt:'',updatedAt:'',blocks:levels.map((level,i)=>({id:`heading-${i}`,type:'heading',text:`Heading ${i} <&>`,...(level===undefined?{}:{level})}))});
const research=levels=>({...emptyResearchWorkspace(),reports:[report(levels)]});

test('REM-029 imported report editor labels do not substitute a different artifact kind',async t=>{
  const {root,storage,workspace,project}=await fixture(t),value=emptyResearchWorkspace(),id='same-id',now='2026-11-30T16:00:00Z';
  value.artifacts=[{id,kind:'document',label:'UNRELATED_DOCUMENT_TITLE',value:'https://example.com/doc',description:'Document evidence',createdAt:now,updatedAt:now}];
  value.reports=[{...report([]),blocks:[{id:'reference',type:'evidence',text:'Historical source ref',evidenceRef:{kind:'source',id}}]}];
  await storage.saveResearchWorkspace(project.path,value);
  const archive=await exportClaimspanProject(project.path,path.join(root,'typed-editor.claimspan'),{exportType:'research',includeClips:false,includeAttachedSources:false},'test',()=>{});
  const imported=await importClaimspanProject(archive,workspace,'copy',()=>{}),bundle=await storage.loadProject(imported.projectPath),ref=bundle.research.reports[0].blocks[0].evidenceRef;
  assert.deepEqual(ref,{kind:'source',id});assert.equal(bundle.research.artifacts[0].kind,'document');
  assert.equal(researchEntityLabel(bundle.research,[],ref),id);
  assert.equal(researchEntityLabel(bundle.research,[],{kind:'document',id}),'UNRELATED_DOCUMENT_TITLE');
  assert.match(renderEvidenceReport(bundle.research.reports[0],bundle.research,[]),/Missing research reference/);
  // Render the actual editor component, not a hand-written facsimile. Effects
  // do not execute during SSR; restore the temporary TypeScript loader below.
  const ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
  const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),file=path.join(repo,'src/components/ResearchWorkspacePanel.tsx');
  const previous=Module._extensions['.ts'];
  const compile=(module,filename)=>module._compile(ts.transpileModule(require('node:fs').readFileSync(filename,'utf8'),{fileName:filename,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true,jsx:ts.JsxEmit.ReactJSX}}).outputText,filename);
  try{
    Module._extensions['.ts']=compile;const component=new Module(file);component.filename=file;component.paths=Module._nodeModulePaths(path.dirname(file));compile(component,file);
    const html=renderToStaticMarkup(React.createElement(component.exports.ResearchWorkspacePanel,{projectPath:bundle.project.path,workspace:bundle.research,segments:[],preferences:{},mode:'report',onChange:async()=>{},onAddMatrix:()=>{},onClose:()=>{}}));
    const header=html.match(/<div class="report-block-head">[\s\S]*?<\/span>/)?.[0];
    assert.ok(header);assert.match(header,/<span>same-id<\/span>/);assert.doesNotMatch(header,/UNRELATED_DOCUMENT_TITLE/);
  }finally{if(previous)Module._extensions['.ts']=previous;else delete Module._extensions['.ts'];}
});

test('REM-023 reports resolve evidence by kind and ID, not by coincident IDs in other collections',()=>{
  const workspace=emptyResearchWorkspace(),id='shared-entity-id',now='2026-11-30T16:00:00Z';
  workspace.artifacts=[{id,kind:'document',label:'Document title',value:'https://example.com/document',description:'Document detail',createdAt:now,updatedAt:now}];
  workspace.events=[{id,title:'Event title',description:'Event detail',notes:'',date:'2026-01-01T00:30:00+14:00',precision:'time',category:'',confidence:'high',sourceRefs:[],segmentIds:[],caseIds:[],createdAt:now,updatedAt:now}];
  workspace.cases=[{id,title:'Case title',description:'Case detail',notes:'',color:'#94602f',status:'Open',tags:[],segmentIds:[],evidenceIds:[],relationshipIds:[],provider:'codex-cli',messages:[],createdAt:now,updatedAt:now}];
  validateResearchWorkspace(workspace);
  for(const [kind,label,detail]of [['document','Document title','Document detail'],['event','Event title','Event detail'],['case','Case title','Case detail']])for(const type of ['evidence','quotation']){
    const value={...report([]),blocks:[{id:'typed-ref',type,text:'Quoted text',evidenceRef:{kind,id}}]};
    const html=renderEvidenceReport(value,workspace,[]);
    assert.ok(html.includes(label),`${type} should resolve ${kind}`);assert.ok(html.includes(detail));
    for(const other of ['Document title','Event title','Case title'].filter(value=>value!==label))assert.ok(!html.includes(other),`${kind} must not resolve ${other}`);
  }
  for(const kind of ['event','case','source']){
    const missing={...workspace,events:[],cases:[]};
    const html=renderEvidenceReport({...report([]),blocks:[{id:'missing',type:'evidence',text:'',evidenceRef:{kind,id}}]},missing,[]);
    assert.match(html,/Missing research reference/);assert.ok(!html.includes('Document title'));assert.ok(!html.includes('Document detail'));
  }
});
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'claimspan-report-regression-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const storage=new StorageService(path.join(root,'data')),workspace=path.join(root,'workspace');await storage.initializeWorkspace(workspace);const project=await storage.createProject(workspace,'Report validation','');return{root,storage,workspace,project};}

test('SEC-001 report heading schema permits only omitted or numeric 1/2/3 levels',()=>{
  assert.doesNotThrow(()=>validateResearchWorkspace(research([undefined,1,2,3])));
  for(const level of invalid)assert.throws(()=>validateResearchWorkspace(research([level])),/heading level/,JSON.stringify(level));
});
test('SEC-001 legacy report rendering never interpolates unchecked tag names',()=>{
  for(const level of [undefined,...invalid])assert.match(renderEvidenceReport(report([level]),emptyResearchWorkspace(),[]),/<h2>Heading 0 &lt;&amp;&gt;<\/h2>/);
  for(const level of [1,2,3])assert.match(renderEvidenceReport(report([level]),emptyResearchWorkspace(),[]),new RegExp(`<h${level}>Heading 0 &lt;&amp;&gt;</h${level}>`));
});
test('SEC-001 invalid report save preserves canonical research and valid archive roundtrip',async t=>{
  const {root,storage,workspace,project}=await fixture(t),valid=research([undefined,1,2,3]);
  await storage.saveResearchWorkspace(project.path,valid);const file=path.join(project.path,'research.json'),before=await fs.readFile(file,'utf8');
  for(const level of invalid){await assert.rejects(storage.saveResearchWorkspace(project.path,research([level])),/heading level/);assert.equal(await fs.readFile(file,'utf8'),before);}
  const archive=await exportClaimspanProject(project.path,path.join(root,'valid.claimspan'),{exportType:'research',includeClips:false,includeAttachedSources:false},'0.6.31',()=>{});
  const imported=await importClaimspanProject(archive,workspace,'copy',()=>{}),bundle=await storage.loadProject(imported.projectPath);
  assert.deepEqual(bundle.research.reports[0].blocks,valid.reports[0].blocks);
});
test('SEC-001 archive import rejects invalid report before exposing a project',async t=>{
  const {root,storage,workspace,project}=await fixture(t),target=path.join(root,'invalid.claimspan');
  const manifest={format:'claimspan',formatVersion:1,projectId:project.id,projectName:project.name,exportType:'research',createdWith:{application:'claimspan',version:'0.6.31'},includes:{sourceVideo:false,clips:false,attachedSources:false}};
  const output=createWriteStream(target),zip=new ZipArchive();const closed=new Promise((resolve,reject)=>{output.once('close',resolve);output.once('error',reject);zip.once('error',reject);});zip.pipe(output);
  for(const [name,value]of [['manifest.json',manifest],['project/project.json',project],['project/research.json',research(['banana'])]])zip.append(JSON.stringify(value),{name});
  await zip.finalize();await closed;
  const before=await fs.readdir(path.join(workspace,'projects'));await assert.rejects(importClaimspanProject(target,workspace,'copy',()=>{}),/heading level/);
  assert.deepEqual(await fs.readdir(path.join(workspace,'projects')),before);assert.equal((await storage.loadProject(project.path)).research.reports.length,0);
});
