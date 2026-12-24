import { CoreArgs } from '../Core';
import { call, Locator, Manifest, same, notice } from '../Core';
import { Comic } from './Comic';
import { display } from '@kit.ArkUI';
import { Ebook } from './Ebook';

interface Position { locator: Locator; percentage: number }
interface Candidate extends Position { deviceId: string; deviceName: string; sequence: number; autoResume: boolean }
interface Confirmation { candidate: Candidate; observed: Record<string,number>; automatic: boolean; previous: string }

@Component
export struct Session {
  @Prop root: string = '';
  @Prop manifestJson: string = '';
  @Prop handoff: string = '';
  @Prop backTick: number = 0;
  onExit: () => void = () => {};
  @StorageProp('active') @Watch('lifecycle') active: boolean = true;
  @State target: string = '';
  @State initial: string = '';
  @State comic: boolean = false;
  @State candidates: Candidate[] = [];
  @State accepting: boolean = false;
  @State percent: number = 0;
  @State upper: number = 0;
  @State hingeBottom: number = 0;
  @State turnTick: number = 0;
  private area?: Area;
  private polling: number = -1;
  private foldChange = (): void => { this.measureHinge(); };
  private measureHinge(): void {
    this.upper=0;
    if (!this.area) return;
    try {
      if (!display.isFoldable() || display.getFoldStatus()!==display.FoldStatus.FOLD_STATUS_HALF_FOLDED) return;
      const ui=this.getUIContext();
      const top=Number(this.area.globalPosition.y);
      for (const crease of display.getCurrentFoldCreaseRegion().creaseRects) {
        if(crease.width<=crease.height) continue;
        const edge=ui.px2vp(crease.top)-top;
        const bottom=edge+ui.px2vp(crease.height);
        if(edge>200 && bottom<Number(this.area.height)-120){this.upper=edge;this.hingeBottom=bottom;return;}
      }
    } catch (_) { this.upper=0; }
  }
  private bookKey: string = '';
  private current: string = '';
  private ready: boolean = false;
  private revision: number = 0;
  private confirmation: Confirmation | null = null;
  private writes: Promise<void> = Promise.resolve();
  private pending: Position | null = null;
  private timer: number = -1;
  private timeout: number = -1;
  private closed: boolean = false;
  private leaving: boolean = false;
  private failure: string = '';
  aboutToAppear(): void {
    const value = JSON.parse(this.manifestJson) as Manifest;
    this.bookKey = value.book.id;
    this.comic = value.book.mediaType === 'comic';
    this.initial = value.book.progress ? JSON.stringify(value.book.progress.locator) : '';
    this.current = this.initial;
    this.percent = value.book.progress?.percentage ?? 0;
    if (this.handoff) this.revision++;
    try { if(display.isFoldable()) display.on('foldStatusChange',this.foldChange); } catch (_) {}
    this.polling=setInterval(()=>{if(this.active&&!this.accepting&&!this.leaving)this.checkCandidates();},10000);
    this.pull();
  }
  private async checkCandidates(): Promise<void> {
    try {
      const cached=await call<Candidate[]>('get_sync_candidates',{bookId:this.bookKey} as CoreArgs);
      if(!this.closed&&!this.accepting&&JSON.stringify(cached)!==JSON.stringify(this.candidates)){
        this.candidates=cached; this.consider();
      }
    } catch (_) {}
  }
  aboutToDisappear(): void {
    this.closed = true; clearTimeout(this.timeout); clearTimeout(this.timer); clearInterval(this.polling);
    try { if(display.isFoldable())display.off('foldStatusChange',this.foldChange); } catch (_) {}
  }
  private lifecycle(): void { if (this.active) this.pull(); else this.flush(); }
  private async pull(): Promise<void> {
    try {
      const list = await call<Candidate[]>('refresh_book_sync', {bookId:this.bookKey} as CoreArgs);
      if (!this.closed && !this.accepting) { this.candidates = list; this.consider(); }
    } catch (e) {
      const cached = await call<Candidate[]>('get_sync_candidates',{bookId:this.bookKey} as CoreArgs).catch((): Candidate[] => []);
      if (!this.closed && !this.accepting) { this.candidates = cached; this.consider(); }
    }
  }
  private consider(): void {
    if (this.ready && !this.revision && this.candidates.length === 1 && this.candidates[0].autoResume) this.accept(true);
  }
  private flush(): Promise<void> {
    clearTimeout(this.timer);
    const pos = this.pending;
    this.pending = null;
    if (pos) {
      this.writes = this.writes.then(async () => {
        try {
          await call<void>('save_progress', {bookId:this.bookKey,locator:pos.locator,percentage:pos.percentage} as CoreArgs);
          this.failure = '';
        } catch (e) { this.failure = String(e); if (!this.pending) this.pending = pos; notice('阅读进度未保存：' + this.failure); }
      });
    }
    return this.writes;
  }
  private reportPosition(raw: string, pct: number): void {
    if (this.closed || !raw || !Number.isFinite(pct)) return;
    const loc = JSON.parse(raw) as Locator;
    const confirm = this.confirmation;
    if (confirm) {
      if (!same(confirm.candidate.locator,loc)) return;
      clearTimeout(this.timeout);
      this.confirmation = null;
      this.current = raw; this.percent = pct; this.revision++;
      this.writes = this.writes.then(async () => {
        try {
          const c = confirm.candidate;
          await call<void>('complete_sync_candidate',{bookId:this.bookKey, deviceId:c.deviceId, sequence:c.sequence,
            locator:loc,percentage:pct,observed:confirm.observed,automatic:confirm.automatic} as CoreArgs);
          this.candidates = await call<Candidate[]>('get_sync_candidates',{bookId:this.bookKey} as CoreArgs);
        } catch (e) { notice('接力未保存：' + String(e)); }
        finally { this.accepting = false; }
      });
      return;
    }
    const changed = !this.current || !same(JSON.parse(this.current) as Locator, loc);
    this.current = raw; this.percent = pct;
    if (!this.ready) {
      this.ready = true; this.consider();
      return;
    } else if (!changed) return;
    else this.revision++;
    this.pending = { locator: loc, percentage: pct };
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.flush(); }, 350);
  }
  private async accept(auto: boolean): Promise<void> {
    if (this.accepting || !this.ready || !this.candidates.length || this.leaving) return;
    this.accepting = true;
    const c = this.candidates[0];
    const observed: Record<string,number> = {};
    this.candidates.forEach((v: Candidate) => { observed[v.deviceId] = v.sequence; });
    const revision = this.revision;
    try {
      await this.flush();
      if (this.failure) throw new Error(this.failure);
      const goal = await call<Position>('accept_sync_candidate',{bookId:this.bookKey,deviceId:c.deviceId,sequence:c.sequence} as CoreArgs);
      if (this.closed || this.leaving || revision !== this.revision) { this.accepting=false; return; }
      c.locator = goal.locator;
      this.confirmation = {candidate:c,observed:observed,automatic:auto,previous:this.current};
      if (this.current && same(JSON.parse(this.current) as Locator,goal.locator)) { this.reportPosition(this.current,this.percent); return; }
      this.target = JSON.stringify(goal.locator) + (this.target === JSON.stringify(goal.locator) ? ' ' : '');
      this.timeout = setTimeout(()=>{
        const prev = this.confirmation?.previous;
        this.confirmation = null; this.accepting = false;
        if (prev) this.target = prev;
        notice('未到达远端位置，已保留本机记录');
      },12000);
    } catch (e) { this.accepting = false; notice(String(e)); }
  }
  private async ignore(): Promise<void> {
    const c = this.candidates[0];
    if (!c) return;
    try {
      await call<void>('ignore_sync_candidate',{bookId:this.bookKey,deviceId:c.deviceId,sequence:c.sequence} as CoreArgs);
      this.candidates = this.candidates.filter((v:Candidate)=>v.deviceId!==c.deviceId || v.sequence!==c.sequence);
    } catch (e) { notice(String(e)); }
  }
  private async exit(): Promise<void> {
    if (this.leaving) return;
    this.leaving = true;
    try {
      await this.flush();
      if (this.failure) { this.leaving=false; return; }
      await call<void>('set_active_book');
      this.closed = true; this.onExit();
    } catch (e) { this.leaving=false; notice(String(e)); }
  }
  private intent(): void {
    this.revision++;
    if (this.confirmation) { clearTimeout(this.timeout); this.confirmation=null; this.accepting=false; }
  }
  build() {
    Stack({alignContent:Alignment.Top}) {
      Stack(){
      if (this.comic) {
        Comic({manifestJson:this.manifestJson,initial:this.initial,target:this.target,backTick:this.backTick,turnTick:this.turnTick,
          onExit:()=>{this.exit();},onIntent:()=>{this.intent();},onPosition:(s:string,n:number)=>{this.reportPosition(s,n);}})
      } else {
        Ebook({root:this.root,manifestJson:this.manifestJson,initial:this.initial,target:this.target,backTick:this.backTick,handoff:this.handoff,turnTick:this.turnTick,
          onExit:()=>{this.exit();},onIntent:()=>{this.intent();},onPosition:(s:string,n:number)=>{this.reportPosition(s,n);}})
      }
      }.width('100%').height(this.upper>0?this.upper:'100%').clip(true)
      if(this.upper>0){
        Row({space:20}){
          Button('上一页').backgroundColor('#514942').onClick(()=>{this.turnTick--;})
          Text((100*this.percent).toFixed(1)+'%').fontColor('#FFFEF9')
          Button('下一页').backgroundColor('#AA482C').onClick(()=>{this.turnTick++;})
        }.width('100%').justifyContent(FlexAlign.Center).padding({top:28}).position({x:0,y:this.hingeBottom})
      }
      if (this.candidates.length && !this.accepting) {
        Column({space:8}) {
          Text(this.candidates[0].deviceName+' 上的阅读位置').fontWeight(FontWeight.Medium).fontColor('#26211F')
          Text(`本机 ${(this.percent*100).toFixed(1)}%  →  远端 ${(this.candidates[0].percentage*100).toFixed(1)}%`).fontSize(14).fontColor('#655C54')
          Row({space:12}) {
            Button('忽略').backgroundColor('#F8E7DE').fontColor('#AA482C').onClick(()=>{this.ignore();})
            Button('跳转').backgroundColor('#AA482C').onClick(()=>{this.accept(false);})
          }
        }.padding(16).backgroundColor('#F9FFFDF9').borderRadius(22).width('90%').constraintSize({maxWidth:420}).margin({top:64})
      }
    }.height('100%').width('100%').backgroundColor('#191819').onAreaChange((_,area)=>{this.area=area;this.measureHinge();})
  }
}
