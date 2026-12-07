import { useCallback, useEffect, useState, type PropsWithChildren } from 'react';
import { AlertTriangle, ArchiveRestore, FolderOpen, Plus, Settings as SettingsIcon, Trash2, ArrowRight, Clock3, Network } from 'lucide-react';
import type { EvidenceMatrixBundle, EvidenceMatrixScope, EvidenceMatrixSummary, Preferences, ProjectBundle, ProjectImportPreview, ProjectRecord } from './shared/types';
import { SettingsPanel } from './components/SettingsPanel';
import { ProjectView } from './components/ProjectView';
import { ApplicationMenuBar } from './components/ApplicationMenuBar';
import { EvidenceMatrixWorkspace } from './components/EvidenceMatrixWorkspace';
import { DockableWorkspace } from './components/DockableWorkspace';
import { MatrixScopePicker, validMatrixScope } from './components/MatrixScopePicker';
import { evidenceMatrixVisibleAtWorkspaceHome, matrixProjectReferences } from './lib/evidenceMatrix';
import claimspanMark from '../build/branding/claimspan-mark.svg';
import claimspanProjectIcon from '../build/branding/claimspan-project-file-icon.svg';
import claimspanWordmark from '../build/branding/claimspan-wordmark.svg';
import claimspanWordmarkDark from '../build/branding/claimspan-wordmark-dark.svg';

import { flushPendingEdits, recoverPendingEdits } from './lib/drafts';

export function App() {
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [matrices, setMatrices] = useState<EvidenceMatrixSummary[]>([]);
  const [matrixBundle, setMatrixBundle] = useState<EvidenceMatrixBundle | null>(null);
  const [bundle, setBundle] = useState<ProjectBundle | null>(null);
  const [settings, setSettings] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<ProjectImportPreview | null>(null);
  const [importIntent, setImportIntent] = useState<'open' | 'import'>('import');
  const [importing, setImporting] = useState(false);
  const [importJob,setImportJob]=useState<string>();
  const [startupArchivePath, setStartupArchivePath] = useState<string | null>(null);

  const refreshProjects = useCallback(async (workspace = preferences?.workspacePath) => {
    if (!workspace) { setProjects([]); return; }
    try { setProjects(await window.claimspanApi.listProjects(workspace)); } catch (reason) { setError(message(reason)); }
  }, [preferences?.workspacePath]);
  const refreshMatrices = useCallback(async (workspace = preferences?.workspacePath) => {
    if (!workspace) { setMatrices([]); return; }
    try { setMatrices(await window.claimspanApi.listEvidenceMatrices(workspace)); } catch (reason) { setError(message(reason)); }
  }, [preferences?.workspacePath]);

  useEffect(() => { void Promise.all([window.claimspanApi.getPreferences(), window.claimspanApi.getWindowState()]).then(async ([prefs, windowState]) => {
    setPreferences(prefs);
    setStartupArchivePath(windowState.archivePath);
    if (windowState.projectPath) {
      await recoverPendingEdits(windowState.projectPath);
      const loaded = await window.claimspanApi.loadProject(windowState.projectPath);
      if (windowState.segmentId && loaded.segments.some((item) => item.id === windowState.segmentId)) { const segment = loaded.segments.find((item) => item.id === windowState.segmentId)!; loaded.project.uiState = { ...loaded.project.uiState, selectedSegmentId: segment.id, playhead: segment.start }; }
      setBundle(loaded);
    } else if (prefs.workspacePath) { const [nextProjects, nextMatrices] = await Promise.all([window.claimspanApi.listProjects(prefs.workspacePath), window.claimspanApi.listEvidenceMatrices(prefs.workspacePath)]); setProjects(nextProjects); setMatrices(nextMatrices); }
  }).catch(reason=>setError(message(reason))).finally(() => setLoading(false)); }, []);
  useEffect(()=>{const listener=(event:Event)=>setError((event as CustomEvent).detail);window.addEventListener('claimspan:save-error',listener);const off=window.claimspanApi.onFlushRequested(async()=>{ document.body.inert=true; try {await flushPendingEdits();} catch(error){document.body.inert=false;throw error;} });return()=>{off();window.removeEventListener('claimspan:save-error',listener);};},[]);
  useEffect(() => window.claimspanApi.onPreferencesChanged(setPreferences), []);
  useEffect(()=>window.claimspanApi.onJob(event=>{if(event.type==='archive' && event.id.startsWith('archive-import-'))setImportJob(['started','progress'].includes(event.status)?event.id:undefined);}),[]);
  useEffect(() => {
    if (!preferences) return;
    document.documentElement.dataset.theme = preferences.theme;
    document.documentElement.style.colorScheme = preferences.theme;
  }, [preferences?.theme]);
  useEffect(() => {
    const workspacePath = preferences?.workspacePath;
    if (!workspacePath || !startupArchivePath) return;
    const archivePath = startupArchivePath;
    setStartupArchivePath(null);
    setImportIntent('open');
    setError(null);
    void window.claimspanApi.previewProjectImport(archivePath, workspacePath).then(setImportPreview).catch(reason => setError(message(reason)));
  }, [preferences?.workspacePath, startupArchivePath]);
  useEffect(() => window.claimspanApi.onFileMenuCommand((command) => {
    if (command === 'save') void flushPendingEdits().catch((reason) => setError(message(reason)));
    if (command === 'open-project') void chooseImport('open');
    if (command === 'import-project') void chooseImport('import');
  }), [preferences?.workspacePath]);

  async function chooseWorkspace() {
    try { const workspacePath = await window.claimspanApi.chooseWorkspace(); if (!workspacePath) return; const next = await window.claimspanApi.getPreferences(); setPreferences(next); const [nextProjects, nextMatrices] = await Promise.all([window.claimspanApi.listProjects(workspacePath), window.claimspanApi.listEvidenceMatrices(workspacePath)]); setProjects(nextProjects); setMatrices(nextMatrices); } catch (reason) { setError(message(reason)); }
  }

  async function openProject(projectPath: string, segmentId?: string) { setError(null); try { await window.claimspanApi.openProjectWindow(projectPath, segmentId); } catch (reason) { setError(message(reason)); } }
  async function chooseImport(intent: 'open' | 'import' = 'import') { const workspacePath = preferences?.workspacePath; if (!workspacePath) return; setError(null); setImportIntent(intent); try { setImportPreview(await window.claimspanApi.chooseProjectImport(workspacePath)); } catch (reason) { setError(message(reason)); } }
  async function importProject(mode: 'normal' | 'copy') { const workspacePath = preferences?.workspacePath; if (!workspacePath || !importPreview) return; setImporting(true); setError(null); try { const result = await window.claimspanApi.importProjectArchive(importPreview.archivePath, workspacePath, mode); setImportPreview(null); await window.claimspanApi.openProjectWindow(result.projectPath); await refreshProjects(workspacePath); } catch (reason) { setError(message(reason)); } finally { setImporting(false); } }
  async function importMatrix(mode: 'reuse' | 'copy') { const workspacePath = preferences?.workspacePath; if (!workspacePath) return; setError(null); try { const result = await window.claimspanApi.importMatrixBundle(workspacePath, mode); if (!result) return; await Promise.all([refreshProjects(workspacePath), refreshMatrices(workspacePath)]); setMatrixBundle(await window.claimspanApi.loadEvidenceMatrix(workspacePath, result.matrixId)); } catch (reason) { setError(message(reason)); } }

  if(!loading && !preferences && error)return <ApplicationFrame><div className="splash"><p role="alert">{error}</p><button className="button" onClick={()=>location.reload()}>Retry</button><button className="button" onClick={()=>void window.claimspanApi.quit()}>Quit</button></div></ApplicationFrame>;
  if (loading || !preferences) return <ApplicationFrame><div className="splash"><div className="brand-mark"><img src={claimspanMark} alt="" /></div><div>Opening claimspan…</div></div></ApplicationFrame>;
  if (!preferences.workspacePath) return <ApplicationFrame><Onboarding onChoose={chooseWorkspace} error={error} /></ApplicationFrame>;

  if (bundle) return <ApplicationFrame><ProjectView initial={bundle} preferences={preferences} onPreferences={setPreferences} onBack={() => void window.claimspanApi.closeWindow()} onSettings={() => setSettings(true)} settingsOpen={settings} closeSettings={() => setSettings(false)} />
    {importPreview && <ProjectImportDialog preview={importPreview} intent={importIntent} busy={importing} onCancel={() => {if(importing){if(importJob)void window.claimspanApi.cancelArchive(importJob).catch(reason=>setError(message(reason)));}else setImportPreview(null);}} onOpenExisting={(projectPath) => { setImportPreview(null); void openProject(projectPath); }} onImport={(mode) => void importProject(mode)} />}
    {error && <Toast text={error} onClose={() => setError(null)} />}</ApplicationFrame>;

  if (matrixBundle) return <ApplicationFrame><DockableWorkspace key={matrixBundle.matrix.id} workspaceId={`matrix:${matrixBundle.matrix.id}`} kind="matrix" panels={[{ id: 'evidence-matrix', title: `Evidence Matrix · ${matrixBundle.matrix.name}`, minimumWidth: 620, minimumHeight: 420, content: <EvidenceMatrixWorkspace workspacePath={preferences.workspacePath} initial={matrixBundle} availableProjects={projects} onOpenProject={openProject} onClose={() => { setMatrixBundle(null); void refreshMatrices(); }}/> }]}/>{error && <Toast text={error} onClose={() => setError(null)}/>}</ApplicationFrame>;

  return <ApplicationFrame><div className="app-shell browser-shell">
    <header className="browser-header"><div className="brand brand-wordmark" aria-label="claimspan"><img className="wordmark-dark-surface" src={claimspanWordmark} alt="claimspan"/><img className="wordmark-light-surface" src={claimspanWordmarkDark} alt="claimspan"/></div><button className="button ghost" onClick={() => setSettings(true)}><SettingsIcon size={16} /> Settings</button></header>
    <ProjectBrowser workspace={preferences.workspacePath} projects={projects} matrices={matrices} onOpen={openProject} onOpenMatrix={(matrixId) => void window.claimspanApi.loadEvidenceMatrix(preferences.workspacePath!, matrixId).then(setMatrixBundle).catch((reason) => setError(message(reason)))} onImportMatrix={(mode) => void importMatrix(mode)} onMatricesRefresh={() => refreshMatrices()} onRefresh={() => refreshProjects()} onImport={() => void chooseImport('import')} />
    {importPreview && <ProjectImportDialog preview={importPreview} intent={importIntent} busy={importing} onCancel={() => {if(importing){if(importJob)void window.claimspanApi.cancelArchive(importJob).catch(reason=>setError(message(reason)));}else setImportPreview(null);}} onOpenExisting={(projectPath) => { setImportPreview(null); void openProject(projectPath); }} onImport={(mode) => void importProject(mode)} />}
    {settings && <SettingsPanel preferences={preferences} onChange={setPreferences} onClose={() => { setSettings(false); void refreshProjects(); }} />}
    {error && <Toast text={error} onClose={() => setError(null)} />}
  </div></ApplicationFrame>;
}

function ApplicationFrame({ children }: PropsWithChildren) {
  return <div className="application-frame"><ApplicationMenuBar/><div className="application-content">{children}</div></div>;
}

function Onboarding({ onChoose, error }: { onChoose: () => void; error: string | null }) {
  return <main className="onboarding"><section className="onboarding-card"><div className="onboarding-icon"><FolderOpen size={34} /></div><div className="eyebrow">claimspan</div><h1>Choose Research Workspace</h1><p>This folder will contain your claimspan projects, transcripts, clips, notes and project metadata.</p><div className="callout"><strong>Your work stays yours.</strong><span>Project data is stored as portable JSON and Markdown alongside your media references.</span></div><button className="button primary large" onClick={onChoose}><FolderOpen size={18} /> Choose Folder</button><button className="button ghost" onClick={() => void window.claimspanApi.quit()}>Quit</button>{error && <p className="error-text">{error}</p>}</section></main>;
}

function ProjectBrowser({ workspace, projects, matrices, onOpen, onOpenMatrix, onImportMatrix, onMatricesRefresh, onRefresh, onImport }: { workspace: string; projects: ProjectRecord[]; matrices: EvidenceMatrixSummary[]; onOpen: (path: string) => void; onOpenMatrix: (id: string) => void; onImportMatrix: (mode: 'reuse' | 'copy') => void; onMatricesRefresh: () => void; onRefresh: () => void; onImport: () => void }) {
  const [creating, setCreating] = useState(false); const [matrixCreating, setMatrixCreating] = useState(false); const [matrixImportOpen, setMatrixImportOpen] = useState(false); const [name, setName] = useState(''); const [description, setDescription] = useState(''); const [matrixName, setMatrixName] = useState(''); const [matrixDescription, setMatrixDescription] = useState(''); const [matrixScope, setMatrixScope] = useState<EvidenceMatrixScope>({ kind: 'workspace', projectIds: projects.map((project) => project.id), includeFutureProjects: true }); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null); const [pendingDelete, setPendingDelete] = useState<ProjectRecord | null>(null); const [pendingMatrixDelete, setPendingMatrixDelete] = useState<EvidenceMatrixSummary | null>(null);
  const visibleMatrices = matrices.filter(evidenceMatrixVisibleAtWorkspaceHome);
  async function create() { if (!name.trim()) return; setBusy(true); setError(null); try { const project = await window.claimspanApi.createProject(workspace, name, description); setCreating(false); setName(''); setDescription(''); await onOpen(project.path); onRefresh(); } catch (reason) { setError(message(reason)); } finally { setBusy(false); } }
  async function deleteProject() { if (!pendingDelete) return; setBusy(true); setError(null); try { await window.claimspanApi.deleteProject(workspace, pendingDelete.path); setPendingDelete(null); await onRefresh(); } catch (reason) { setError(message(reason)); } finally { setBusy(false); } }
  async function createMatrix() { if (!matrixName.trim() || !validMatrixScope(matrixScope)) return; setBusy(true); setError(null); try { const created = await window.claimspanApi.createEvidenceMatrix(workspace, matrixName, matrixDescription); const saved = await window.claimspanApi.saveEvidenceMatrix(workspace, { ...created.matrix, scope: matrixScope, projects: matrixProjectReferences(matrixScope, projects), updatedAt: new Date().toISOString() }); setMatrixCreating(false); setMatrixName(''); setMatrixDescription(''); onMatricesRefresh(); onOpenMatrix(saved.matrix.id); } catch (reason) { setError(message(reason)); } finally { setBusy(false); } }
  async function deleteMatrix() { if (!pendingMatrixDelete) return; setBusy(true); setError(null); try { await window.claimspanApi.deleteEvidenceMatrix(workspace, pendingMatrixDelete.id); setPendingMatrixDelete(null); onMatricesRefresh(); } catch (reason) { setError(message(reason)); } finally { setBusy(false); } }
  return <main className="project-browser"><div className="project-browser-title"><div><div className="eyebrow">Local workspace</div><h1>Your research</h1><p title={workspace}>{workspace}</p></div><div className="browser-actions"><button className="button secondary" onClick={onImport}><ArchiveRestore size={17}/> Import Project</button><button className="button primary" onClick={() => setCreating(true)}><Plus size={18} /> New Project</button></div></div>
    <section className="matrix-home-section"><div className="section-row"><div><h2 className="section-title">Evidence Matrices</h2><p>Cross-project canvases remain available while source projects are closed. Project-only canvases stay inside their owner project.</p></div><div className="button-row"><button className="button secondary" onClick={() => setMatrixImportOpen(true)}><ArchiveRestore size={16}/> Import Matrix</button><button className="button primary" onClick={() => setMatrixCreating(true)}><Network size={17}/> New Evidence Matrix</button></div></div>{visibleMatrices.length ? <div className="matrix-home-grid">{visibleMatrices.map((matrix) => <article key={matrix.id}><button onClick={() => onOpenMatrix(matrix.id)} aria-label={`Open Evidence Matrix ${matrix.name}`}><Network size={22}/><span><strong>{matrix.name}</strong><small>{matrix.scope.includeFutureProjects ? 'All current and future projects' : `${matrix.scope.projectIds.length} selected projects`} · {matrix.nodeCount} nodes · updated {new Date(matrix.updatedAt).toLocaleString()}</small><p>{matrix.description || 'Cross-project evidence canvas'}</p></span></button><button className="icon-button danger-text" title={`Delete ${matrix.name}`} onClick={() => setPendingMatrixDelete(matrix)}><Trash2 size={14}/></button></article>)}</div> : <div className="matrix-home-empty"><Network size={24}/><span>Create a cross-project Canvas, or open a project to work with its private Matrix.</span></div>}</section>
    {matrixImportOpen && <div className="modal-backdrop"><section className="modal compact"><div className="modal-title"><div><div className="eyebrow">Dependency-aware bundle</div><h2>Import Evidence Matrix</h2></div><button className="icon-button" onClick={() => setMatrixImportOpen(false)}>×</button></div><p>Choose how project identities should be handled when the bundle references projects already present in this workspace.</p><button type="button" className="choice-card matrix-import-choice" onClick={() => { setMatrixImportOpen(false); onImportMatrix('reuse'); }}><span><strong>Reuse matching projects</strong><small>Recommended. Stable project IDs reconnect the Matrix to existing canonical projects.</small></span></button><button type="button" className="choice-card matrix-import-choice" onClick={() => { setMatrixImportOpen(false); onImportMatrix('copy'); }}><span><strong>Import independent copies</strong><small>Every bundled project receives a new ID; all Matrix references are remapped safely.</small></span></button><div className="modal-actions"><button className="button ghost" onClick={() => setMatrixImportOpen(false)}>Cancel</button></div></section></div>}
    {matrixCreating && <div className="modal-backdrop"><form className="modal compact" onSubmit={(event) => { event.preventDefault(); void createMatrix(); }}><div className="modal-title"><div><div className="eyebrow">Evidence canvas</div><h2>Create Evidence Matrix</h2></div><button type="button" className="icon-button" onClick={() => setMatrixCreating(false)}>×</button></div><label>Matrix name<input autoFocus value={matrixName} onChange={(event) => setMatrixName(event.target.value)}/></label><label>Description <span className="muted">optional</span><textarea value={matrixDescription} onChange={(event) => setMatrixDescription(event.target.value)}/></label><MatrixScopePicker value={matrixScope} projects={projects} onChange={setMatrixScope}/>{!validMatrixScope(matrixScope) && <div className="warning-box">Choose an owner project or at least one visible project.</div>}{error && <div className="error-box">{error}</div>}<div className="modal-actions"><button type="button" className="button ghost" onClick={() => setMatrixCreating(false)}>Cancel</button><button className="button primary" disabled={!matrixName.trim() || busy || !validMatrixScope(matrixScope)}>{busy ? 'Creating…' : 'Create Matrix'}</button></div></form></div>}
    {creating && <div className="modal-backdrop"><form className="modal compact" onSubmit={(event) => { event.preventDefault(); void create(); }}><div className="modal-title"><div><div className="eyebrow">New research project</div><h2>Create project</h2></div><button type="button" className="icon-button" onClick={() => setCreating(false)}>×</button></div><label>Project name<input autoFocus value={name} onChange={(event) => setName(event.target.value)} /></label><label>Description <span className="muted">optional</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} /></label>{error && <div className="error-box">{error}</div>}<div className="modal-actions"><button type="button" className="button ghost" onClick={() => setCreating(false)}>Cancel</button><button className="button primary" disabled={!name.trim() || busy}>{busy ? 'Creating…' : 'Create Project'} <ArrowRight size={16} /></button></div></form></div>}
    {pendingDelete && <div className="modal-backdrop"><section className="modal compact delete-project-dialog"><div className="modal-title"><div><div className="eyebrow danger-eyebrow"><AlertTriangle size={14}/> Permanent deletion</div><h2>Delete “{pendingDelete.name}”?</h2></div><button className="icon-button" disabled={busy} onClick={() => setPendingDelete(null)}>×</button></div><div className="warning-box delete-project-warning"><strong>This cannot be undone.</strong><span>The complete project folder will be deleted, including copied media, transcripts, segments, notes, exported clips, and Research Chat history. Source media referenced outside the project folder will not be touched.</span></div><p className="path-preview" title={pendingDelete.path}>{pendingDelete.path}</p>{error && <div className="error-box">{error}</div>}<div className="modal-actions"><button className="button ghost" disabled={busy} onClick={() => setPendingDelete(null)}>Cancel</button><button className="button delete-project-confirm" disabled={busy} onClick={() => void deleteProject()}><Trash2 size={15}/>{busy ? 'Deleting…' : 'Delete project'}</button></div></section></div>}
    {pendingMatrixDelete && <div className="modal-backdrop"><section className="modal compact"><div className="modal-title"><div><div className="eyebrow danger-eyebrow">Canvas deletion</div><h2>Delete “{pendingMatrixDelete.name}”?</h2></div><button className="icon-button" onClick={() => setPendingMatrixDelete(null)}>×</button></div><p>This removes only the Matrix layout, local notes, connectors, regions, and Matrix timelines. Referenced projects and canonical evidence remain unchanged.</p><div className="modal-actions"><button className="button ghost" onClick={() => setPendingMatrixDelete(null)}>Cancel</button><button className="button delete-project-confirm" disabled={busy} onClick={() => void deleteMatrix()}><Trash2 size={14}/> Delete Matrix</button></div></section></div>}
    {projects.length ? <section><h2 className="section-title">Recent Projects</h2><div className="project-grid">{projects.map((project) => <article className="project-card" key={project.id}><button className="project-card-open" onClick={() => onOpen(project.path)} aria-label={`Open ${project.name}`}><span className="project-card-icon"><img src={claimspanProjectIcon} alt="" /></span><span className="project-card-copy"><strong>{project.name}</strong><span>{project.description || 'Source-media research project'}</span><small><Clock3 size={12} /> Updated {new Date(project.updatedAt).toLocaleString()}</small></span><ArrowRight size={18} className="project-arrow" /></button><button className="project-card-delete" title={`Delete ${project.name}`} aria-label={`Delete ${project.name}`} onClick={() => { setError(null); setPendingDelete(project); }}><Trash2 size={16}/></button></article>)}</div></section> : <section className="empty-browser"><div className="empty-visual"><span /><span /><span /></div><h2>Build an evidence trail through time</h2><p>Create a project, add source media, and turn exact transcript passages into durable research objects.</p><button className="button primary" onClick={() => setCreating(true)}><Plus size={18} /> Create your first project</button></section>}
  </main>;
}

function ProjectImportDialog({ preview, intent, busy, onCancel, onOpenExisting, onImport }: { preview: ProjectImportPreview; intent: 'open' | 'import'; busy: boolean; onCancel: () => void; onOpenExisting: (path: string) => void; onImport: (mode: 'normal' | 'copy') => void }) {
  const opening = intent === 'open';
  return <div className="modal-backdrop"><section className="modal compact archive-dialog"><div className="modal-title"><div><div className="eyebrow"><ArchiveRestore size={13}/> claimspan archive</div><h2>{opening ? 'Open' : 'Import'} {preview.manifest.projectName}</h2></div><button className="icon-button" onClick={onCancel}>×</button></div>
    <div className="import-overview"><span><small>Archive type</small><strong>{preview.manifest.exportType === 'portable' ? 'Portable Project' : 'Research Project'}</strong></span><span><small>Created with</small><strong>claimspan {preview.manifest.createdWith.version}</strong></span><span><small>Source media</small><strong>{preview.sourceVideoIncluded ? 'Included' : 'External / locate later'}</strong></span><span><small>Project ID</small><strong title={preview.manifest.projectId}>{preview.manifest.projectId.slice(0, 12)}…</strong></span></div>
    <p className="path-preview">Destination: {preview.destinationPath}</p>
    {preview.duplicateProjectPath && <div className="warning-box"><strong>This project already exists.</strong><span>Open the existing project or import an independent copy with a new project ID.</span></div>}
    {busy && <div className="archive-progress"><progress/><span>Validating and extracting into the workspace…</span></div>}
    <div className="modal-actions"><button className="button ghost" onClick={onCancel}>{busy ? 'Cancel import' : 'Cancel'}</button>{preview.duplicateProjectPath && <button className="button secondary" disabled={busy} onClick={() => onOpenExisting(preview.duplicateProjectPath!)}>Open existing window</button>}<button className="button primary" disabled={busy} onClick={() => onImport(preview.duplicateProjectPath ? 'copy' : 'normal')}>{busy ? 'Importing…' : preview.duplicateProjectPath ? 'Import as copy' : opening ? 'Open in new window' : 'Import project'}</button></div>
  </section></div>;
}

function Toast({ text, onClose }: { text: string; onClose: () => void }) { return <div className="toast error-box">{text}<button className="icon-button" onClick={onClose}>×</button></div>; }
export function message(reason: unknown): string { return reason instanceof Error ? reason.message : String(reason); }
