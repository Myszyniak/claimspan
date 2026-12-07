import { useEffect, useMemo, useState } from 'react';
import { Maximize2, Network, Plus } from 'lucide-react';
import type { EvidenceMatrixBundle, EvidenceMatrixScope, EvidenceMatrixSummary, ProjectRecord } from '../shared/types';
import { evidenceMatrixVisibleToProject, matrixProjectReferences } from '../lib/evidenceMatrix';
import { MatrixScopePicker, validMatrixScope } from './MatrixScopePicker';

interface Props {
  workspacePath: string;
  project: ProjectRecord;
  availableProjects: ProjectRecord[];
  embedded?: boolean;
  onOpen: (bundle: EvidenceMatrixBundle) => void;
  onOpenFullscreen?: (bundle: EvidenceMatrixBundle) => void;
  onClose: () => void;
}

export function EvidenceMatrixLauncher({ workspacePath, project, availableProjects, embedded = false, onOpen, onOpenFullscreen, onClose }: Props) {
  const [matrices, setMatrices] = useState<EvidenceMatrixSummary[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [scope, setScope] = useState<EvidenceMatrixScope>({ kind: 'project', projectId: project.id });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const visibleMatrices = useMemo(() => matrices?.filter((matrix) => evidenceMatrixVisibleToProject(matrix, project.id)) ?? null, [matrices, project.id]);

  useEffect(() => {
    let active = true;
    void window.claimspanApi.listEvidenceMatrices(workspacePath).then((items) => { if (active) setMatrices(items); }).catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; };
  }, [workspacePath]);

  async function open(matrixId: string, fullscreen = false) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const loaded = await window.claimspanApi.loadEvidenceMatrix(workspacePath, matrixId);
      if (fullscreen && onOpenFullscreen) onOpenFullscreen(loaded); else onOpen(loaded);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setBusy(false); }
  }

  async function create() {
    if (!name.trim() || busy || !validMatrixScope(scope)) return;
    setBusy(true); setError('');
    try {
      const created = await window.claimspanApi.createEvidenceMatrix(workspacePath, name.trim(), description.trim());
      const timestamp = new Date().toISOString();
      const matrix = { ...created.matrix, scope, projects: matrixProjectReferences(scope, availableProjects), updatedAt: timestamp };
      onOpen(await window.claimspanApi.saveEvidenceMatrix(workspacePath, matrix));
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setBusy(false); }
  }

  const content = <section className={embedded ? 'matrix-launcher-embedded' : 'modal matrix-launcher-dialog'}>
    <div className="modal-title"><div><div className="eyebrow"><Network size={13}/> Evidence Matrix</div><h2>{embedded ? 'Project canvases' : 'Open Evidence Matrix'}</h2></div>{!embedded && <button className="icon-button" disabled={busy} aria-label="Close Evidence Matrix browser" onClick={onClose}>×</button>}</div>
    <p>Open a project-only canvas or a cross-project Matrix visible to “{project.name}”.</p>
    {matrices === null && !error && <div className="status-line">Loading Evidence Matrices…</div>}
    {visibleMatrices && visibleMatrices.length > 0 && <div className="matrix-launcher-list">{visibleMatrices.map((matrix) => <div className="matrix-launcher-entry" key={matrix.id}><button disabled={busy} onClick={() => void open(matrix.id)}><Network size={19}/><span><strong>{matrix.name}</strong><small>{matrix.scope.kind === 'project' ? 'Project-only' : matrix.scope.includeFutureProjects ? 'All current and future projects' : `${matrix.scope.projectIds.length} selected projects`} · {matrix.nodeCount} nodes · {matrix.attachmentCount} files</small><em>{matrix.description || 'Evidence canvas'}</em></span></button>{onOpenFullscreen && <button className="icon-button" disabled={busy} title="Open fullscreen" aria-label={`Open ${matrix.name} fullscreen`} onClick={() => void open(matrix.id, true)}><Maximize2 size={15}/></button>}</div>)}</div>}
    {visibleMatrices?.length === 0 && !creating && <div className="matrix-home-empty"><Network size={22}/><span>No Evidence Matrix is visible to this project yet.</span></div>}
    {creating ? <form className="matrix-launcher-create" onSubmit={(event) => { event.preventDefault(); void create(); }}><label>Matrix name<input autoFocus value={name} onChange={(event) => setName(event.target.value)}/></label><label>Description <span className="muted">optional</span><textarea value={description} onChange={(event) => setDescription(event.target.value)}/></label><MatrixScopePicker value={scope} projects={availableProjects} lockedProjectId={project.id} onChange={setScope}/>{!validMatrixScope(scope) && <div className="warning-box">Choose at least one project.</div>}<div className="button-row"><button type="button" className="button ghost" disabled={busy} onClick={() => setCreating(false)}>Cancel</button><button className="button primary" disabled={!name.trim() || busy || !validMatrixScope(scope)}>{busy ? 'Creating…' : 'Create and open'}</button></div></form> : <button className="button primary" disabled={busy} onClick={() => setCreating(true)}><Plus size={14}/> New Evidence Matrix</button>}
    {error && <div className="error-box">{error}</div>}
    {!embedded && <div className="modal-actions"><button className="button ghost" disabled={busy} onClick={onClose}>Close</button></div>}
  </section>;
  return embedded ? content : <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>{content}</div>;
}
