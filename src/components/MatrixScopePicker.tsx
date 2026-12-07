import type { EvidenceMatrixScope, ProjectRecord } from '../shared/types';

export function MatrixScopePicker({ value, projects, lockedProjectId, onChange }: {
  value: EvidenceMatrixScope;
  projects: ProjectRecord[];
  lockedProjectId?: string;
  onChange: (value: EvidenceMatrixScope) => void;
}) {
  const ownerId = value.kind === 'project' ? value.projectId : lockedProjectId ?? projects[0]?.id ?? '';
  const workspaceScope = value.kind === 'workspace' ? value : { kind: 'workspace' as const, projectIds: lockedProjectId ? [lockedProjectId] : projects[0] ? [projects[0].id] : [], includeFutureProjects: false };
  return <fieldset className="matrix-scope-picker">
    <legend>Matrix visibility</legend>
    <label className={`choice-card ${value.kind === 'project' ? 'selected' : ''}`}>
      <input type="radio" name="matrix-scope" checked={value.kind === 'project'} onChange={() => onChange({ kind: 'project', projectId: lockedProjectId ?? ownerId })}/>
      <span><strong>Project-only Matrix</strong><small>Visible only inside its owner project.</small></span>
    </label>
    {value.kind === 'project' && !lockedProjectId && <label>Owner project<select value={ownerId} onChange={(event) => onChange({ kind: 'project', projectId: event.target.value })}>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>}
    <label className={`choice-card ${value.kind === 'workspace' ? 'selected' : ''}`}>
      <input type="radio" name="matrix-scope" checked={value.kind === 'workspace'} onChange={() => onChange(workspaceScope)}/>
      <span><strong>Cross-project Matrix</strong><small>Available only in the projects selected below.</small></span>
    </label>
    {value.kind === 'workspace' && <div className="matrix-scope-projects">
      <label className="check-row"><input type="checkbox" checked={value.includeFutureProjects} onChange={(event) => onChange({ ...value, includeFutureProjects: event.target.checked, projectIds: event.target.checked ? projects.map((project) => project.id) : value.projectIds })}/><span><strong>All current and future projects</strong><small>New projects will automatically see and contribute to this Matrix.</small></span></label>
      {!value.includeFutureProjects && <div className="matrix-scope-project-list">{projects.map((project) => <label className="check-row" key={project.id}><input type="checkbox" checked={value.projectIds.includes(project.id)} onChange={(event) => onChange({ ...value, projectIds: event.target.checked ? [...new Set([...value.projectIds, project.id])] : value.projectIds.filter((id) => id !== project.id) })}/><span>{project.name}</span></label>)}</div>}
    </div>}
  </fieldset>;
}

export function validMatrixScope(scope: EvidenceMatrixScope): boolean {
  return scope.kind === 'project' ? Boolean(scope.projectId) : scope.includeFutureProjects || scope.projectIds.length > 0;
}
