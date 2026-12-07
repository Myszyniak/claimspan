import { useEffect, useState } from 'react';
import { BookOpenText, FolderOpen, Save } from 'lucide-react';
import { message } from '../App';

export function ProjectContextDialog({ projectPath, projectName, onClose }: { projectPath: string; projectName: string; onClose: () => void }) {
  const [context, setContext] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void window.claimspanApi.getProjectContext(projectPath)
      .then((value) => { if (active) setContext(value); })
      .catch((reason) => { if (active) setError(message(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectPath]);

  async function save() {
    setSaving(true); setError('');
    try { await window.claimspanApi.saveProjectContext(projectPath, context); onClose(); }
    catch (reason) { setError(message(reason)); }
    finally { setSaving(false); }
  }

  return <div className="modal-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="modal project-context-modal" onClick={(event) => event.stopPropagation()}>
    <div className="modal-title"><div><div className="eyebrow"><BookOpenText size={14}/> Project context</div><h2>{projectName}</h2></div><button className="icon-button" onClick={onClose}>×</button></div>
    <p className="context-explanation">Describe the goal, scope, terminology, source requirements, research standards, and constraints an optional AI provider should follow. The latest version is included with every in-app Research Chat request and stored as <code>RESEARCH_CONTEXT.md</code> in the project folder.</p>
    {loading ? <div className="context-loading">Loading project context…</div> : <textarea className="project-context-editor" autoFocus value={context} onChange={(event) => setContext(event.target.value)} placeholder={'# Project goal\n\nWhat are we investigating?\n\n## Research rules\n\n- Required sources and citation style\n- Claims that need special verification\n- Desired language and output format\n- Important exclusions or assumptions'} />}
    {error && <div className="error-box">{error}</div>}
    <div className="modal-actions"><button className="button ghost" onClick={() => void window.claimspanApi.openProjectContext(projectPath)}><FolderOpen size={15}/> Open file</button><span className="context-path">RESEARCH_CONTEXT.md</span><button className="button ghost" onClick={onClose}>Cancel</button><button className="button primary" disabled={loading || saving} onClick={() => void save()}><Save size={15}/> {saving ? 'Saving…' : 'Save context'}</button></div>
  </section></div>;
}
