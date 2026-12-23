import type { Locator } from './types';
type Pending = {bookId:string;locator:Locator;percentage:number;revision:number};
export class ProgressWriter {
  private pending=new Map<string,Pending>();
  private revisions=new Map<string,number>();
  private timer:ReturnType<typeof setTimeout>|null=null;
  private deadline:number|null=null;
  private tail:Promise<void>=Promise.resolve();
  private write:(bookId:string,locator:Locator,percentage:number)=>Promise<unknown>;
  private onError:(error:unknown)=>void;
  private delay:number;
  private maxDelay:number;
  constructor(write:(bookId:string,locator:Locator,percentage:number)=>Promise<unknown>,onError:(error:unknown)=>void,delay=250,maxDelay=2000){this.write=write;this.onError=onError;this.delay=delay;this.maxDelay=maxDelay;}
  schedule(bookId:string,locator:Locator,percentage:number){
    const revision=(this.revisions.get(bookId)??0)+1;this.revisions.set(bookId,revision);
    this.pending.set(bookId,{bookId,locator,percentage,revision});
    // 持续翻页会不断重置防抖计时器；从本批第一条记录起算最多 maxDelay 必须提交一次。
    if(this.deadline===null)this.deadline=Date.now()+this.maxDelay;
    this.arm();
  }
  private arm(){
    if(this.timer)clearTimeout(this.timer);
    const wait=this.deadline===null?this.delay:Math.min(this.delay,Math.max(0,this.deadline-Date.now()));
    this.timer=setTimeout(()=>{void this.flush().catch(this.onError);},wait);
  }
  /** Keep atomic remote-position adoption in the same close/flush ordering as page saves. */
  commit<T>(work:()=>Promise<T>):Promise<T>{
    const run=this.flush().then(work);
    this.tail=run.then(()=>{},()=>{});
    return run;
  }
  flush():Promise<void>{
    if(this.timer){clearTimeout(this.timer);this.timer=null;}
    this.deadline=null;
    const run=this.tail.catch(()=>{}).then(async()=>{
      // Take the batch only when this serialized turn actually executes. An earlier
      // failure may have requeued data after a close-request flush was enqueued.
      while(this.pending.size){
        const batch=[...this.pending.values()];this.pending.clear();
        for(let i=0;i<batch.length;i++){
          const item=batch[i];
          try{await this.write(item.bookId,item.locator,item.percentage);}
          catch(error){
            for(const failed of batch.slice(i))if(this.revisions.get(failed.bookId)===failed.revision)this.pending.set(failed.bookId,failed);
            throw error;
          }
        }
      }
      if(this.timer){clearTimeout(this.timer);this.timer=null;}
    });
    this.tail=run;return run;
  }
}
