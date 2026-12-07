import { useEffect, useRef, useState } from 'react';
import { Network, Plus } from 'lucide-react';
import type { EvidenceMatrixSummary, MatrixNodeKind, MatrixSourceReference, ProjectRecord } from '../shared/types';
import { addMatrixNode, evidenceMatrixVisibleToProject, matrixProjectReferences } from '../lib/evidenceMatrix';

export interface MatrixAddMaterial {
  kind: MatrixNodeKind;
  title: string;
  text: string;
  source: MatrixSourceReference;
  status?: string;
  tags?: string[];
  sourceLinks?: string[];
  color?: string;
  contextLens?: import('../shared/types').ContextLens;
}

export function AddToMatrixDialog({ workspacePath, project, material, onClose, onAdded }: {
  workspacePath: string;
  project: ProjectRecord;
  material: MatrixAddMaterial;
  onClose: () => void;
  onAdded: (message: string) => void;
}) {
  const [matrices, setMatrices] = useState<EvidenceMatrixSummary[] | null>(null);
  const [name, setName] = useState('Evidence Matrix');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const automatic = useRef(false);

  async function add(matrixId: string) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const bundle = await window.claimspanApi.loadEvidenceMatrix(workspacePath, matrixId);
      const next = addMatrixNode(bundle.matrix, { ...material, tags: material.tags ?? [], sourceLinks: material.sourceLinks ?? [] });
      await window.claimspanApi.saveEvidenceMatrix(workspacePath, next);
      onAdded(`${material.title} added to ${bundle.matrix.name}.`);
      onClose();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setBusy(false); }
  }

  async function createAndAdd() {
    if (!name.trim() || busy) return;
    setBusy(true); setError('');
    try {
      const created = await window.claimspanApi.createEvidenceMatrix(workspacePath, name.trim(), `Created from ${project.name}`);
      await window.claimspanApi.saveEvidenceMatrix(workspacePath, { ...created.matrix, scope: { kind: 'project', projectId: project.id }, projects: matrixProjectReferences({ kind: 'project', projectId: project.id }, [project]), updatedAt: new Date().toISOString() });
      setBusy(false);
      await add(created.matrix.id);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setBusy(false); }
  }

  useEffect(() => {
    let active = true;
    void window.claimspanApi.listEvidenceMatrices(workspacePath).then((value) => {
      if (!active) return;
      const visible = value.filter((matrix) => evidenceMatrixVisibleToProject(matrix, project.id));
      setMatrices(visible);
      if (visible.length === 1 && !automatic.current) { automatic.current = true; void add(visible[0].id); }
    }).catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; };
  }, [workspacePath]);

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}><section className="modal compact matrix-destination-dialog">
    <div className="modal-title"><div><div className="eyebrow"><Network size={13}/> Evidence Matrix</div><h2>Add research material</h2></div><button className="icon-button" disabled={busy} onClick={onClose}>×</button></div>
    <p className="matrix-material-preview"><strong>{material.title}</strong><span>{material.text.slice(0, 240)}</span>{material.source.aiGenerated && <small>AI-generated research material · unverified</small>}</p>
    {matrices === null && !error && <div className="status-line">Loading Evidence Matrices…</div>}
    {matrices && matrices.length > 1 && <div className="matrix-destination-list">{matrices.map((matrix) => <button key={matrix.id} disabled={busy} onClick={() => void add(matrix.id)}><Network size={16}/><span><strong>{matrix.name}</strong><small>{matrix.projectCount} projects · {matrix.nodeCount} nodes</small></span></button>)}</div>}
    {matrices?.length === 0 && <><p>No Evidence Matrix exists yet. Create one without leaving this project.</p><label>Matrix name<input autoFocus value={name} onChange={(event) => setName(event.target.value)}/></label><button className="button primary" disabled={!name.trim() || busy} onClick={() => void createAndAdd()}><Plus size={14}/> Create and add</button></>}
    {matrices?.length === 1 && <div className="status-line">Adding to {matrices[0].name}…</div>}
    {error && <div className="error-box">{error}</div>}
    <div className="modal-actions"><button className="button ghost" disabled={busy} onClick={onClose}>Cancel</button></div>
  </section></div>;
}
