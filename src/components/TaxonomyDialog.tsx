import { useState } from 'react';
import { Link2, Plus, Tag, Trash2 } from 'lucide-react';
import type { ProjectTaxonomy, RelationDefinition, StatusDefinition } from '../shared/types';
import { normaliseProjectTaxonomy } from '../lib/taxonomy';
import { EmojiPicker } from './EmojiPicker';

export type TaxonomyMode = 'statuses' | 'relations';

export function TaxonomyDialog({ mode, taxonomy, onSave, onClose }: {
  mode: TaxonomyMode;
  taxonomy: ProjectTaxonomy;
  onSave: (taxonomy: ProjectTaxonomy) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => normaliseProjectTaxonomy(taxonomy));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const statusesInvalid = draft.statuses.some((item) => !item.label.trim() || !item.emoji.trim());
  const relationsInvalid = draft.relations.some((item) => !item.label.trim());
  const invalid = mode === 'statuses' ? statusesInvalid : relationsInvalid;

  function updateStatus(index: number, patch: Partial<StatusDefinition>) {
    setDraft((value) => ({ ...value, statuses: value.statuses.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item) }));
  }
  function updateRelation(index: number, patch: Partial<RelationDefinition>) {
    setDraft((value) => ({ ...value, relations: value.relations.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item) }));
  }
  function addStatus() {
    setDraft((value) => value.statuses.length >= 200 ? value : ({ ...value, statuses: [...value.statuses, { id: `status-${crypto.randomUUID()}`, label: 'New status', emoji: '🏷️', color: '#94602f' }] }));
  }
  function addRelation() {
    setDraft((value) => value.relations.length >= 200 ? value : ({ ...value, relations: [...value.relations, { id: `relation-${crypto.randomUUID()}`, label: 'New relation', color: '#94602f' }] }));
  }
  function removeStatus(index: number) {
    if (draft.statuses.length <= 1) return;
    const item = draft.statuses[index];
    if (!confirm(`Remove “${item.label}” from the global status list? Existing segments keep this value until you reassign them.`)) return;
    setDraft((value) => ({ ...value, statuses: value.statuses.filter((_, itemIndex) => itemIndex !== index), retiredStatuses: [...(value.retiredStatuses ?? []).filter((entry) => entry.id !== item.id), item] }));
  }
  function removeRelation(index: number) {
    if (draft.relations.length <= 1) return;
    const item = draft.relations[index];
    if (!confirm(`Remove “${item.label}” from the global connection list? Existing connections keep this value until you reassign them.`)) return;
    setDraft((value) => ({ ...value, relations: value.relations.filter((_, itemIndex) => itemIndex !== index), retiredRelations: [...(value.retiredRelations ?? []).filter((entry) => entry.id !== item.id), item] }));
  }
  async function save() {
    if (invalid || busy) return;
    setBusy(true); setError('');
    try { await onSave(normaliseProjectTaxonomy(draft)); onClose(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  const statuses = mode === 'statuses';
  return <div className="modal-backdrop"><section className="modal taxonomy-manager-modal" aria-modal="true" role="dialog" aria-labelledby="taxonomy-manager-title">
    <div className="modal-title"><div><div className="eyebrow">{statuses ? <Tag size={13}/> : <Link2 size={13}/>} Global library</div><h2 id="taxonomy-manager-title">{statuses ? 'Add / remove statuses' : 'Add / remove connection types'}</h2></div><button className="icon-button" onClick={onClose} aria-label="Close">×</button></div>
    <p className="taxonomy-manager-intro">These options are shared by every claimspan project on this computer. Removing an option never rewrites existing research.</p>
    {statuses ? <>
      <div className="taxonomy-manager-labels status"><span>Emoji</span><span>Status name</span><span>Color</span><span/></div>
      <div className="taxonomy-manager-list">{draft.statuses.map((item, index) => <div className="taxonomy-manager-row status" key={item.id}><EmojiPicker value={item.emoji} label={`Choose emoji for ${item.label}`} onChange={(emoji) => updateStatus(index, { emoji })}/><input value={item.label} maxLength={200} aria-label="Status name" onChange={(event) => updateStatus(index, { label: event.target.value })}/><input className="taxonomy-color-input" type="color" value={item.color} aria-label={`Color for ${item.label}`} onChange={(event) => updateStatus(index, { color: event.target.value })}/><button className="icon-button danger" disabled={draft.statuses.length === 1} title="Remove from the global list" onClick={() => removeStatus(index)}><Trash2 size={14}/></button></div>)}</div>
      <button className="button secondary taxonomy-add" disabled={draft.statuses.length >= 200} onClick={addStatus}><Plus size={14}/> Add status</button>
    </> : <>
      <div className="taxonomy-manager-labels relation"><span>Preview</span><span>Connection type</span><span>Color</span><span/></div>
      <div className="taxonomy-manager-list">{draft.relations.map((item, index) => <div className="taxonomy-manager-row relation" key={item.id}><span className="relation-preview" style={{ color: item.color }}>⟶</span><input value={item.label} maxLength={200} aria-label="Connection type name" onChange={(event) => updateRelation(index, { label: event.target.value })}/><input className="taxonomy-color-input" type="color" value={item.color} aria-label={`Color for ${item.label}`} onChange={(event) => updateRelation(index, { color: event.target.value })}/><button className="icon-button danger" disabled={draft.relations.length === 1} title="Remove from the global list" onClick={() => removeRelation(index)}><Trash2 size={14}/></button></div>)}</div>
      <button className="button secondary taxonomy-add" disabled={draft.relations.length >= 200} onClick={addRelation}><Plus size={14}/> Add connection type</button>
    </>}
    {invalid && <div className="taxonomy-notice" role="alert">{statuses ? 'Every status needs both a name and an emoji.' : 'Every connection type needs a name.'}</div>}
    {error && <div className="error-box small" role="alert">{error}</div>}
    <div className="modal-actions"><button className="button ghost" disabled={busy} onClick={onClose}>Cancel</button><button className="button primary" disabled={busy || invalid} onClick={() => void save()}>{busy ? 'Saving…' : 'Save for all projects'}</button></div>
  </section></div>;
}
