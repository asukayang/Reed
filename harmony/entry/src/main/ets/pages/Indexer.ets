import { CoreArgs } from '../Core';
import { webview } from '@kit.ArkWeb';
import { call, Manifest } from '../Core';

interface Batch { ready?: boolean; error?: boolean; parts: Object[]; done: boolean }
export class ReaderEvents {
  receive: (text: string) => void = () => {};
  post(raw: string): void { setTimeout(()=>this.receive(raw),0); }
}

@Component
export struct Indexer {
  @Prop root: string = '';
  @Prop @Watch('change') ids: string = '[]';
  onStatus: (status: string) => void = () => {};
  private controller: webview.WebviewController = new webview.WebviewController();
  private events: ReaderEvents = new ReaderEvents();
  private running: boolean = false;
  private ready: boolean = false;
  private live: boolean = true;
  private reply: (value: Batch | null) => void = () => {};
  aboutToAppear(): void {
    this.events.receive = (raw: string) => {
      const batch = JSON.parse(raw) as Batch;
      if (batch.ready) { this.ready = true; this.change(); } else this.reply(batch);
    };
  }
  aboutToDisappear(): void { this.live = false; this.reply(null); }
  private pull(param: string): Promise<Batch | null> {
    return new Promise<Batch | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 45000);
      this.reply = (batch: Batch | null) => { clearTimeout(timer); resolve(batch); };
      this.controller.runJavaScript(`window.pullIndex(${param});true`).catch(() => this.reply(null));
    });
  }
  change(): void { if (this.ready && !this.running && this.live) this.buildIndex(this.ids); }
  async buildIndex(ids: string): Promise<void> {
    this.running = true;
    try {
      const plan = await call<Record<string,string>>('search_plan', { ids: JSON.parse(ids) as string[] } as CoreArgs);
      const keys = Object.keys(plan);
      let failed = 0;
      for (let i = 0; i < keys.length && this.live && this.ids === ids; i++) {
        this.onStatus(`正在索引，还剩 ${keys.length-i} 本`);
        const book = keys[i];
        try {
          let input = JSON.stringify(await call<Manifest>('get_reader_manifest', { bookId: book } as CoreArgs));
          while (this.live) {
            const batch = await this.pull(input);
            if (!this.live) return;
            if (!batch) throw new Error('索引超时');
            if (batch.error || !batch.parts) { failed++; break; }
            await call<void>('search_append', { book: book, stamp: plan[book], parts: batch.parts, done: batch.done } as CoreArgs);
            if (batch.done) break;
            input = '';
          }
        } catch (e) { failed++; }
      }
      if (this.live) this.onStatus(failed ? `${failed} 本未完成索引` : '');
    } catch (e) { if (this.live) this.onStatus('索引不可用'); }
    finally { this.running = false; if (this.live && this.ids !== ids) this.change(); }
  }
  build() {
    Web({ src: this.root + 'reader/indexer.html', controller: this.controller })
      .javaScriptProxy({ object: this.events, name: 'ReedEvents', methodList: ['post'], controller: this.controller })
      .fileAccess(false).width(1).height(1).opacity(0).hitTestBehavior(HitTestMode.None)
  }
}
