import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

const appRoot=process.env.CLAIMSPAN_TEST_APP_ROOT ?? fileURLToPath(new URL('..',import.meta.url));
const require = createRequire(path.join(appRoot,'package.json'));
const { exportEvidenceReportPdf, renderEvidenceReport } = require(path.join(appRoot,'dist-electron/electron/report.js'));

const requestedOutput = process.argv[2];
if (requestedOutput && !path.isAbsolute(requestedOutput)) throw new Error('The optional output directory must be absolute.');
const outputDirectory = requestedOutput ?? await fs.mkdtemp(path.join(os.tmpdir(), 'claimspan-pdf-report-'));
const temporaryOutput = !requestedOutput;
app.setPath('userData',path.join(outputDirectory,'profile'));
app.on('window-all-closed', () => undefined);

app.whenReady().then(async () => {
try {
  await fs.mkdir(outputDirectory, { recursive: true });
  const createdAt = new Date().toISOString();
  const segment = { id: 'SEG-0001', label: 'Źródło Α', title: 'Polish and Greek evidence', start: 72.125, end: 91.875, transcriptSnapshot: 'Zażółć gęślą jaźń. Ελληνικό απόσπασμα παραμένει αμετάβλητο.', laneId: 'lane-1', createdAt, updatedAt: createdAt, status: 'Verified', tags: [], sources: [], clips: [], codex: { cwd: outputDirectory, status: 'disabled' } };
  const workspace = { version: 1, cases: [], artifacts: [{ id: 'source-one', kind: 'source', label: 'Public source', value: 'https://example.com/evidence', description: 'Clickable source citation', createdAt, updatedAt: createdAt }], relationships: [], relationDefinitions: [], events: [{ id: 'event-one', title: 'Spring event', description: 'Approximate event date.', date: 'spring 2022', precision: 'uncertain', category: 'test', confidence: 'low', sourceRefs: [], segmentIds: ['SEG-0001'], caseIds: [], createdAt, updatedAt: createdAt }], reports: [] };
  // These IDs are valid within their separate collections. PDF citations must
  // resolve the kind as well as the ID, including after an archive import.
  workspace.artifacts.push({id:'typed-collision',kind:'document',label:'WRONG_DOCUMENT_LABEL_DO_NOT_RENDER',value:'',description:'Wrong document content',createdAt,updatedAt:createdAt});
  workspace.events.push({...workspace.events[0],id:'typed-collision',title:'TYPED_EVENT_REFERENCE',description:'Correct event evidence'});
  workspace.cases.push({id:'typed-collision',title:'TYPED_CASE_REFERENCE',description:'Correct case evidence',notes:'',color:'#94602f',status:'Open',tags:[],segmentIds:[],evidenceIds:[],relationshipIds:[],provider:'codex-cli',messages:[],createdAt,updatedAt:createdAt});
  const longTitle=`LongUnbrokenTitle${'abcdefghij'.repeat(12)}TITLE_END_MARKER`;
  const longUrl=`https://example.com/${'longpath'.repeat(80)}URL_END_MARKER`;
  const longCell=`TABLE_START_${'VeryLongUnbrokenEvidenceCell'.repeat(70)}_TABLE_END_MARKER`;
  const longQuote=`QUOTE_START_${'abcdefghijklmnopqrstuvwxyz'.repeat(80)}_QUOTE_END_MARKER`;
  const paragraphs = Array.from({ length: 90 }, (_, index) => ({ id: `paragraph-${index}`, type: 'paragraph', text: `Long paragraph ${index + 1}: ${'Evidence remains traceable and readable. '.repeat(18)}` }));
  const report = { id: 'report-one', title: `Evidence Report — Raport dowodowy — Αναφορά ${longTitle}`, subtitle: 'Unicode, pagination, quotations, links, tables, and missing references', blocks: [
    {id:'font-control',type:'paragraph',text:'BODY_FONT_CONTROL must remain readable at the configured 10.5 point font size.'},
    { id: 'heading', type: 'heading', text: 'Canonical evidence', level: 2 },
    { id: 'heading-one', type: 'heading', text: 'Heading level one', level: 1 },
    { id: 'heading-three', type: 'heading', text: 'Heading level three', level: 3 },
    { id: 'heading-legacy', type: 'heading', text: 'Legacy heading remains readable', level: 'banana' },
    { id: 'quote', type: 'quotation', text: segment.transcriptSnapshot, evidenceRef: { kind: 'segment', id: segment.id } },
    { id: 'source', type: 'evidence', text: 'Researcher-authored note.', evidenceRef: { kind: 'source', id: 'source-one' } },
    { id: 'missing', type: 'evidence', text: '', evidenceRef: { kind: 'segment', id: 'SEG-9999' } },
    { id: 'list', type: 'list', text: 'First item\nSecond item\nThird item' },
    { id: 'link', type: 'link', text: 'Open cited source', url: 'https://example.com/evidence' },
    { id: 'table', type: 'table', text: '', rows: [['Claim', 'Evidence'], ['Unicode', 'Zażółć · Ελληνικά']] },
    {id:'typed-event',type:'evidence',text:'',evidenceRef:{kind:'event',id:'typed-collision'}},
    {id:'typed-case',type:'quotation',text:'Case-specific quotation',evidenceRef:{kind:'case',id:'typed-collision'}},
    {id:'missing-typed-source',type:'evidence',text:'',evidenceRef:{kind:'source',id:'typed-collision'}},
    {id:'long-url',type:'link',text:'',url:longUrl},
    {id:'long-quote',type:'quotation',text:longQuote,evidenceRef:{kind:'segment',id:segment.id}},
    {id:'large-table',type:'table',text:'',rows:[['Column one','Column two'],['Long evidence',longCell],...Array.from({length:80},(_,i)=>[`ROW_${i}_START`,`Ordinary wrapping evidence row ${i} ends ROW_${i}_END`])]},
    ...paragraphs,
    {id:'end-marker',type:'paragraph',text:'REPORT_END_MARKER'}
  ], createdAt, updatedAt: createdAt };
  const targets = [path.join(outputDirectory, 'report-first.pdf'), path.join(outputDirectory, 'report-second.pdf')];
  for (const target of targets) {
    await exportEvidenceReportPdf(target, report, workspace, [segment]);
    const data = await fs.readFile(target);
    assert.ok(data.length > 25_000, 'PDF should contain a substantial multi-page document.');
    assert.equal(data.subarray(0, 5).toString(), '%PDF-');
  }
  await fs.writeFile(path.join(outputDirectory,'pdf-expectations.json'),JSON.stringify({targets:targets.map(target=>path.basename(target)),minPages:20,requiredText:[longTitle,longUrl,longCell,longQuote,'TYPED_EVENT_REFERENCE','TYPED_CASE_REFERENCE','Missing research reference.','REPORT_END_MARKER',...Array.from({length:80},(_,i)=>[`ROW_${i}_START`,`ROW_${i}_END`]).flat()],forbiddenText:['WRONG_DOCUMENT_LABEL_DO_NOT_RENDER','Wrong document content'],fontControl:'BODY_FONT_CONTROL',fontSize:10.5},null,2));
  // Portable Electron assertion complements the external PDF content/geometry
  // verifier: the same HTML must fit the A4 print area's width before printing.
  const probe=new BrowserWindow({show:false,width:665,height:900,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  try {
    await probe.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(renderEvidenceReport(report,workspace,[segment]))}`);
    const geometry=await probe.webContents.executeJavaScript(`(()=>({clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,bodyWidth:document.body.getBoundingClientRect().width,tableWidths:[...document.querySelectorAll('table')].map(e=>e.getBoundingClientRect().width)}))()`);
    await fs.writeFile(path.join(outputDirectory,'html-geometry.json'),JSON.stringify(geometry,null,2));
    assert.ok(geometry.scrollWidth<=geometry.clientWidth+1,`Report HTML overflows: ${JSON.stringify(geometry)}`);
    assert.ok(geometry.tableWidths.every(width=>width<=geometry.bodyWidth+1),'Report tables must not enlarge the print area.');
  } finally { probe.destroy(); }
  await assert.rejects(exportEvidenceReportPdf(outputDirectory, report, workspace, [segment]));
  process.stdout.write(JSON.stringify({ ok: true, targets }));
} finally {
  if (temporaryOutput) await fs.rm(outputDirectory, { recursive: true, force: true });
  app.quit();
}
}).catch((error) => { console.error(error); app.exit(1); });
