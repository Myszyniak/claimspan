export interface Timed {start:number;end:number}
export function lowerBound(values:readonly number[],value:number):number {let a=0,b=values.length;while(a<b){const m=(a+b)>>>1;if(values[m]<value)a=m+1;else b=m;}return a;}
export class TimeIndex<T extends Timed> {
  private ordered:T[];private starts:number[];private maxEnds:number[];
  constructor(items:readonly T[]){
    this.ordered=[...items];if(items.some((x,i)=>i>0&&x.start<items[i-1].start))this.ordered.sort((a,b)=>a.start-b.start);
    this.starts=this.ordered.map(x=>x.start);let max=-Infinity;this.maxEnds=this.ordered.map(x=>max=Math.max(max,x.end));
  }
  range(start:number,end:number):T[] {
    const a=Math.min(start,end),b=Math.max(start,end);const from=lowerBound(this.maxEnds,a);
    const found:T[]=[];for(let i=from;i<this.ordered.length&&this.starts[i]<=b;i++)if(this.ordered[i].end>=a)found.push(this.ordered[i]);return found;
  }
}
const indexes = new WeakMap<object,TimeIndex<any>>();
export function timeIndex<T extends Timed>(items:readonly T[]):TimeIndex<T> {let index=indexes.get(items);if(!index){index=new TimeIndex(items);indexes.set(items,index);}return index;}
const idIndexes = new WeakMap<object,Map<string,number>>();
export function idIndex<T extends {id:string}>(items:readonly T[]):Map<string,number> {let index=idIndexes.get(items);if(!index){index=new Map(items.map((item,i)=>[item.id,i]));idIndexes.set(items,index);}return index;}
export function indexByLane<T extends {id:string;laneId:string}>(items:readonly T[]):Map<string,T[]> {const lanes=new Map<string,T[]>();for(const item of items){let group=lanes.get(item.laneId);if(!group){group=[];lanes.set(item.laneId,group);}group.push(item);}return lanes;}
export function windowRange(offsets:readonly number[],top:number,height:number,overscan=300):{start:number;end:number} {return {start:Math.max(0,lowerBound(offsets,Math.max(0,top-overscan))-1),end:Math.min(offsets.length-1,lowerBound(offsets,top+height+overscan)+1)};}

