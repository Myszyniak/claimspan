import { useEffect, useRef, useState } from 'react';
import { FileSearch, Image as ImageIcon, Minus, Plus, Quote, RefreshCw, Trash2, X } from 'lucide-react';
import type { MatrixAttachment, MatrixAttachmentPreview } from '../shared/types';

interface PreviewProps {
  workspacePath: string;
  matrixId: string;
  attachment: MatrixAttachment;
  onRelocate: () => Promise<boolean>;
  onClose: () => void;
  onExcerpt: (text: string, location: { pageNumber?: number; textStart?: number; textEnd?: number }) => void;
  onRelocated: () => void;
}

export function MatrixAttachmentPreviewDialog({ workspacePath, matrixId, attachment, onRelocate, onClose, onExcerpt, onRelocated }: PreviewProps) {
  const [preview, setPreview] = useState<MatrixAttachmentPreview>();
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const [selectionAction, setSelectionAction] = useState<{ x: number; y: number }>();
  const [pdfExcerpt, setPdfExcerpt] = useState('');
  const [excerptStatus, setExcerptStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let active = true; setPreview(undefined); setError('');
    void window.claimspanApi.previewMatrixAttachment(workspacePath, matrixId, attachment.id).then((value) => { if (active) { setPreview(value); setError(value.error ?? ''); } }).catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; };
  }, [workspacePath, matrixId, attachment.id]);

  async function relocate() {
    setBusy(true); setError('');
    try { if (await onRelocate()) onRelocated(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  const current = preview?.attachment ?? attachment;
  const selectedText = preview?.text?.slice(selection.start, selection.end) ?? '';
  function updateTextSelection(element: HTMLTextAreaElement, point?: { x: number; y: number }) {
    const next = { start: element.selectionStart, end: element.selectionEnd };
    setSelection(next); setExcerptStatus('');
    if (!preview?.text?.slice(next.start, next.end).trim()) return setSelectionAction(undefined);
    const bounds = element.getBoundingClientRect();
    setSelectionAction({
      x: Math.max(8, Math.min(window.innerWidth - 210, point?.x ?? bounds.right - 210)),
      y: Math.max(8, Math.min(window.innerHeight - 42, (point?.y ?? bounds.bottom) + 8))
    });
  }
  function addTextExcerpt() {
    if (!selectedText.trim()) return;
    onExcerpt(selectedText, { textStart: selection.start, textEnd: selection.end });
    const caret = selection.end; setSelection({ start: caret, end: caret }); setSelectionAction(undefined); setExcerptStatus('Added to Canvas — continue reading and selecting.');
    window.requestAnimationFrame(() => { textRef.current?.focus({ preventScroll: true }); textRef.current?.setSelectionRange(caret, caret); });
  }
  return <div className="modal-backdrop matrix-attachment-backdrop"><section className="modal matrix-attachment-preview-dialog">
    <div className="modal-title"><div><div className="eyebrow">{current.kind} · {current.storage === 'managed' ? 'managed Matrix copy' : 'external reference'}</div><h2>{current.originalName}</h2></div><button className="icon-button" aria-label="Close attachment preview" onClick={onClose}><X size={17}/></button></div>
    <div className="matrix-attachment-meta"><span>{formatBytes(current.sizeBytes)}</span><span>{current.mimeType}</span><span>{current.fingerprint.slice(0, 12)}…</span>{preview?.truncated && <strong>Preview limited to the first 4 MB</strong>}</div>
    {error ? <div className="matrix-attachment-error"><FileSearch size={22}/><strong>Preview unavailable</strong><span>{error}</span><button className="button secondary" disabled={busy} onClick={() => void relocate()}><RefreshCw size={14}/> Locate file</button></div> : !preview ? <div className="matrix-attachment-loading">Loading preview metadata…</div> : <div className={`matrix-attachment-view kind-${current.kind}`}>
      {current.kind === 'text' && <><textarea ref={textRef} readOnly spellCheck={false} value={preview.text ?? ''} onSelect={(event) => setSelection({ start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd })} onPointerUp={(event) => updateTextSelection(event.currentTarget, { x: event.clientX, y: event.clientY })} onKeyUp={(event) => updateTextSelection(event.currentTarget)}/><div className="matrix-attachment-excerpt-bar"><span>{excerptStatus || (selection.end > selection.start ? `${selection.end - selection.start} selected characters` : 'Select text to create evidence')}</span><button className="button primary compact" disabled={!selectedText.trim()} onClick={addTextExcerpt}><Quote size={13}/> Add selection to Canvas</button></div></>}
      {current.kind === 'image' && <img src={preview.url} alt={current.originalName} onError={() => setError('The image is corrupt or its format is not supported by Chromium.')}/>} 
      {current.kind === 'video' && <video src={preview.url} controls preload="metadata" onError={() => setError('The video is corrupt or uses a codec unavailable in this build of Chromium.')}/>} 
      {current.kind === 'audio' && <audio src={preview.url} controls preload="metadata" onError={() => setError('The audio file is corrupt or uses an unavailable codec.')}/>} 
      {current.kind === 'pdf' && <><object key={page} data={`${preview.url}#page=${page}&view=FitH`} type="application/pdf"><p>Chromium could not render this PDF. Use Open file below.</p></object><div className="matrix-pdf-toolbar" aria-label="PDF page navigation"><button className="icon-button" title="Previous page" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}><Minus size={12}/></button><input aria-label="PDF page number" type="number" min="1" max={preview.pdfPageCount} value={page} onChange={(event) => setPage(Math.max(1, Number(event.target.value) || 1))}/><span>{preview.pdfPageCount ? `/ ${preview.pdfPageCount}` : ''}</span><button className="icon-button" title="Next page" disabled={Boolean(preview.pdfPageCount && page >= preview.pdfPageCount)} onClick={() => setPage((value) => value + 1)}><Plus size={12}/></button></div><div className="matrix-pdf-excerpt"><label>{excerptStatus || `Evidence excerpt from page ${page}`}<textarea value={pdfExcerpt} placeholder="Select text in the PDF viewer, copy it, and paste it here. The page number is preserved with the evidence node." onChange={(event) => { setPdfExcerpt(event.target.value); setExcerptStatus(''); }}/></label><button className="button primary compact" disabled={!pdfExcerpt.trim()} onClick={() => { onExcerpt(pdfExcerpt, { pageNumber: page }); setPdfExcerpt(''); setExcerptStatus('Added to Canvas — continue reading and selecting.'); }}><Quote size={13}/> Add page excerpt</button></div></>}
      {current.kind === 'spreadsheet' && <SpreadsheetPreview preview={preview}/>} 
      {current.kind === 'binary' && <BinaryPreview preview={preview}/>} 
    </div>}
    {selectionAction && current.kind === 'text' && <div className="matrix-text-selection-action" style={{ left: selectionAction.x, top: selectionAction.y }} role="dialog" aria-label="Create Canvas excerpt from selected text" onPointerDown={(event) => event.preventDefault()}><span>Create excerpt?</span><button type="button" onClick={addTextExcerpt}><Quote size={12}/> Yes, add to Canvas</button><button type="button" className="icon-button" aria-label="Dismiss text selection action" onClick={() => setSelectionAction(undefined)}><X size={12}/></button></div>}
    <div className="modal-actions"><button className="button ghost" disabled={busy} onClick={() => void relocate()}><RefreshCw size={14}/> Locate another file</button><button className="button primary" onClick={onClose}>Done</button></div>
  </section></div>;
}

export function SegmentAttachmentPreviewDialog({ projectPath, segmentId, sourceId, label, onClose }: { projectPath: string; segmentId: string; sourceId: string; label: string; onClose: () => void }) {
  const [preview, setPreview] = useState<MatrixAttachmentPreview>(); const [error, setError] = useState('');
  useEffect(() => { let active = true; void window.claimspanApi.previewSegmentAttachment(projectPath, segmentId, sourceId).then((value) => { if (active) { setPreview(value); setError(value.error ?? ''); } }).catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); }); return () => { active = false; }; }, [projectPath, segmentId, sourceId]);
  const current = preview?.attachment;
  return <div className="modal-backdrop matrix-attachment-backdrop"><section className="modal matrix-attachment-preview-dialog">
    <div className="modal-title"><div><div className="eyebrow">Segment attachment · managed copy</div><h2>{current?.originalName ?? label}</h2></div><button className="icon-button" aria-label="Close segment attachment preview" onClick={onClose}><X size={17}/></button></div>
    <div className="matrix-attachment-meta">{current && <><span>{formatBytes(current.sizeBytes)}</span><span>{current.mimeType}</span></>}</div>
    {error ? <div className="matrix-attachment-error"><FileSearch size={22}/><strong>Preview unavailable</strong><span>{error}</span></div> : !preview || !current ? <div className="matrix-attachment-loading">Loading attachment…</div> : <div className={`matrix-attachment-view kind-${current.kind}`}>
      {current.kind === 'text' && <textarea readOnly spellCheck={false} value={preview.text ?? ''}/>} 
      {current.kind === 'image' && <img src={preview.url} alt={current.originalName} onError={() => setError('The image is corrupt or unsupported by Chromium.')}/>} 
      {current.kind === 'video' && <video src={preview.url} controls preload="metadata" onError={() => setError('The video codec is unavailable in this build of Chromium.')}/>} 
      {current.kind === 'audio' && <audio src={preview.url} controls preload="metadata" onError={() => setError('The audio codec is unavailable in this build of Chromium.')}/>} 
      {current.kind === 'pdf' && <object data={`${preview.url}#view=FitH`} type="application/pdf"><p>Chromium could not render this PDF.</p></object>} 
      {current.kind === 'spreadsheet' && <SpreadsheetPreview preview={preview}/>} 
      {current.kind === 'binary' && <BinaryPreview preview={preview}/>} 
    </div>}
    <div className="modal-actions"><button className="button primary" onClick={onClose}>Done</button></div>
  </section></div>;
}

function SpreadsheetPreview({ preview }: { preview: MatrixAttachmentPreview }) {
  return <div className="matrix-spreadsheet-preview"><header><strong>{preview.sheetName ?? 'Spreadsheet'}</strong>{preview.truncated && <span>Preview limited to 500 rows</span>}{preview.warning && <span>{preview.warning}</span>}</header>{preview.table?.length ? <div className="matrix-spreadsheet-scroll"><table><tbody>{preview.table.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>)}</tbody></table></div> : <div className="matrix-attachment-error"><FileSearch size={22}/><strong>No cell preview available</strong><span>{preview.warning}</span></div>}</div>;
}

function BinaryPreview({ preview }: { preview: MatrixAttachmentPreview }) {
  return <div className="matrix-binary-preview"><strong>Safe read-only preview</strong><p>{preview.warning}</p><pre>{preview.hexPreview || 'The file is empty.'}</pre></div>;
}

export function MatrixAttachmentInspectorActions({ workspacePath, matrixId, attachment, onBeforeMutate, onPreview, onRelocated, onRemoved }: { workspacePath: string; matrixId: string; attachment: MatrixAttachment; onBeforeMutate: () => Promise<void>; onPreview: () => void; onRelocated: () => void; onRemoved: () => void }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function relocate() { setBusy(true); setError(''); try { await onBeforeMutate(); const result = await window.claimspanApi.relocateMatrixAttachment(workspacePath, matrixId, attachment.id); if (result) onRelocated(); } catch (reason) { setError(String(reason)); } finally { setBusy(false); } }
  async function remove() { setBusy(true); setError(''); try { await onBeforeMutate(); await window.claimspanApi.removeMatrixAttachment(workspacePath, matrixId, attachment.id); onRemoved(); } catch (reason) { setError(String(reason)); } finally { setBusy(false); } }
  return <div className="matrix-attachment-inspector"><strong>{attachment.originalName}</strong><small>{attachment.kind} · {attachment.storage} · {formatBytes(attachment.sizeBytes)}{attachment.missing ? ' · missing' : ''}</small>{error && <span className="error-text">{error}</span>}<button className="button secondary compact" onClick={onPreview}><ImageIcon size={13}/> Preview inside claimspan</button><button className="button ghost compact" disabled={busy} onClick={() => void relocate()}><RefreshCw size={13}/> Locate</button><button className="button ghost compact danger-text" disabled={busy} onClick={() => void remove()}><Trash2 size={13}/> Remove attachment</button></div>;
}

export function MatrixAttachmentNodePreview({ workspacePath, matrixId, attachment, onOpen }: { workspacePath: string; matrixId: string; attachment: MatrixAttachment; onOpen: () => void }) {
  const [url, setUrl] = useState<string>(); const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (attachment.kind !== 'image' || attachment.missing) return;
    let active = true; void window.claimspanApi.previewMatrixAttachment(workspacePath, matrixId, attachment.id).then((value) => { if (active) { setUrl(value.url); setFailed(Boolean(value.error)); } }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [workspacePath, matrixId, attachment.id, attachment.kind, attachment.missing]);
  return <div className={`matrix-node-attachment ${url ? 'with-thumbnail' : ''}`}>{url && !failed && <img loading="lazy" decoding="async" src={url} alt="" onError={() => setFailed(true)}/>}<div><strong>{attachment.kind}</strong><span>{formatBytes(attachment.sizeBytes)} · {attachment.storage === 'managed' ? 'managed copy' : 'external reference'}</span>{(attachment.missing || failed) && <em>Preview unavailable</em>}</div><button className="button secondary compact" onClick={onOpen}>Preview</button></div>;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`; const units = ['KB', 'MB', 'GB', 'TB']; let value = bytes / 1024; let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[index]}`;
}
