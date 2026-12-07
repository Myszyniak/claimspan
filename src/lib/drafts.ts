import type { ProjectRecord, Segment, SegmentLink, Transcript } from '../shared/types';
import { flushMatrixEdits } from './matrixPersistence';

export type Draft =
  | { kind:'project'; root:string; value:ProjectRecord }
  | { kind:'segment'; root:string; value:Segment }
  | { kind:'notes'; root:string; id:string; value:string }
  | { kind:'context'; root:string; value:string }
  | { kind:'links'; root:string; value:SegmentLink[] }
  | { kind:'transcript'; root:string; value:Transcript };
interface Entry { draft:Draft; revision:number; timer?:ReturnType<typeof setTimeout> }
export interface RecoveryStorage { getItem(key:string):string|null; setItem(key:string,value:string):void; removeItem(key:string):void; length:number; key(index:number):string|null }
const prefix='claimspan-draft:';
export function draftKey(draft:Draft):string { return draft.root+'\0'+draft.kind+('id' in draft?'\0'+draft.id:draft.kind==='segment'?'\0'+draft.value.id:''); }
/** A small ordered write queue; entries survive component unmount and failures. */
export class DraftQueue {
  private entries=new Map<string,Entry>(); private tail:Promise<void>=Promise.resolve(); private revision=0;
  constructor(private storage:RecoveryStorage,private apply:(draft:Draft)=>Promise<unknown>,private failed:(error:unknown)=>void=()=>{}) {}
  schedule(draft:Draft,delay=350):void {
    const key=draftKey(draft); const previous=this.entries.get(key); if(previous?.timer)clearTimeout(previous.timer);
    const entry:Entry={draft:structuredClone(draft),revision:++this.revision};
    // A quota/storage error is visible; never pretend a recovery copy was saved.
    try {this.storage.setItem(prefix+key,JSON.stringify(entry.draft));}catch(error){this.failed(error);}
    this.entries.set(key,entry);
    entry.timer=setTimeout(()=>{entry.timer=undefined;void this.flush().catch(this.failed);},delay);
  }
  async flush():Promise<void> {
    const batch=[...this.entries].sort((a,b)=>a[1].revision-b[1].revision);
    for(const [,entry] of batch)if(entry.timer){clearTimeout(entry.timer);entry.timer=undefined;}
    const operation=this.tail.catch(()=>undefined).then(async()=>{
      for(const [key,entry] of batch){
        if(this.entries.get(key)!==entry)continue;
        await this.apply(entry.draft);
        if(this.entries.get(key)===entry){this.entries.delete(key);this.storage.removeItem(prefix+key);}
      }
    });
    this.tail=operation;
    await operation;
    if(this.entries.size)await this.flush();
  }
  recovery(root:string):Draft[] {
    const values:Draft[]=[];
    for(let index=0;index<this.storage.length;index++){
      const key=this.storage.key(index);if(!key?.startsWith(prefix+root+'\0'))continue;
      const value=JSON.parse(this.storage.getItem(key)!);if(value.root===root)values.push(value);
    }
    return values;
  }
}
async function applyDraft(draft:Draft):Promise<unknown> {
  const api=window.claimspanApi;
  switch(draft.kind) {
    case 'project':return api.saveProject(draft.value);
    case 'segment':return api.saveSegment(draft.root,draft.value);
    case 'notes':return api.saveNotes(draft.root,draft.id,draft.value);
    case 'context':return api.saveProjectContext(draft.root,draft.value);
    case 'links':return api.saveLinks(draft.root,draft.value);
    case 'transcript':return api.saveTranscript(draft.root,draft.value);
    default:throw new Error('Unknown recovery draft type.');
  }
}
let queue:DraftQueue|undefined;
function current():DraftQueue { return queue??=new DraftQueue(localStorage,applyDraft,error=>window.dispatchEvent(new CustomEvent('claimspan:save-error',{detail:String(error)}))); }
export function scheduleDraft(draft:Draft):void {current().schedule(draft);}
export async function flushPendingEdits():Promise<void> {await current().flush();await flushMatrixEdits();}
export async function recoverPendingEdits(root:string):Promise<void> {
  const drafts=current().recovery(root);
  if(drafts.length && confirm('Recover '+drafts.length+' unsaved edit(s) retained from the previous session?')){drafts.forEach(draft=>current().schedule(draft));await current().flush();}
}
