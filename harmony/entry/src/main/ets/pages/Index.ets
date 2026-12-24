import { CoreArgs } from '../Core';
import { common } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { initialize, Book, call, Manifest, readSettings, notice } from '../Core';
import { chooseBooks } from '../Imports';
import { Shelf } from './Shelf';
import { Sources } from './Sources';
import { Indexer } from './Indexer';
import { Session } from './Session';

@Entry
@Component
struct Index {
  @StorageProp('systemDark') systemDark: boolean = false;
  @StorageProp('active') @Watch('resume') active: boolean = true;
  @StorageLink('notice') @Watch('notifyUser') message: string = '';
  @State root: string = '';
  @State failure: string = '';
  @State appearance: string = 'system';
  @State books: Book[] = [];
  @State busy: boolean = false;
  @State wide: boolean = false;
  @State tab: number = 0;
  @State backTick: number = 0;
  @State indexStatus: string = '';
  @State ids: string = '[]';
  @State manifestJson: string = '';
  @State handoff: string = '';
  @State deep: boolean = false;
  @State homeBack: number = 0;
  private refreshTicket: number = 0;
  private timer: number = -1;
  private dark(): boolean { return this.appearance === 'dark' || (this.appearance === 'system' && this.systemDark); }
  private ink(): string { return this.dark() ? '#F6F4EE' : '#211F1C'; }
  private accent(): string { return this.dark() ? '#F3A27C' : '#AA482C'; }
  private notifyUser(): void {
    if (this.message) { this.getUIContext().getPromptAction().showToast({message: this.message}); this.message = ''; }
  }
  aboutToAppear(): void { this.start(); }
  aboutToDisappear(): void { clearInterval(this.timer); }
  private async start(): Promise<void> {
    this.failure = '';
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const url = await initialize(ctx.filesDir, 'HarmonyOS · ' + deviceInfo.productModel);
      this.appearance = (await readSettings()).appAppearance ?? 'system';
      await this.reload();
      this.root = url;
      this.timer = setInterval(() => {
        if (this.active && !this.manifestJson && !this.busy && this.tab === 0) this.refresh();
      }, 5000);
    } catch (e) { this.failure = String(e); }
  }
  private resume(): void { if (this.root && this.active && !this.manifestJson) this.refresh(); }
  private async reload(): Promise<void> {
    const ticket = ++this.refreshTicket;
    const list = await call<Book[]>('list_books');
    if (ticket !== this.refreshTicket) return;
    list.forEach((book: Book) => { book.coverUrl = book.coverPath ?? ''; });
    if (JSON.stringify(list) !== JSON.stringify(this.books)) this.books = list;
    this.ids = JSON.stringify(list.filter((b: Book) => b.mediaType === 'ebook' && !b.id.startsWith('cloud:') && b.cloud?.localAvailable !== false).map((b: Book) => b.id).sort());
  }
  private refresh(): void { this.reload().catch((e: Error) => notice(String(e))); }
  private async theme(mode: string): Promise<void> {
    try {
      const settings = await readSettings();
      settings.appAppearance = mode;
      await call<void>('save_settings', {settings: settings} as CoreArgs);
      this.appearance = mode;
    } catch (e) { notice(String(e)); }
  }
  private async importFiles(folder: boolean): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const message = await chooseBooks(ctx, folder);
      if (message) { await this.reload(); notice(message); }
    } catch (e) { notice(String(e)); } finally { this.busy = false; }
  }
  private async openBook(id: string, hit: string): Promise<void> {
    if (this.busy || this.manifestJson) return;
    this.busy = true;
    try {
      const book = await call<Book>('ensure_book', {bookId:id} as CoreArgs);
      await call<void>('set_active_book', {bookId:book.id} as CoreArgs);
      const value = await call<Manifest>('get_reader_manifest', {bookId:book.id} as CoreArgs);
      this.handoff = book.id === id ? hit : '';
      this.manifestJson = JSON.stringify(value);
    } catch (e) {
      await call<void>('set_active_book').catch(() => {});
      notice(String(e)); this.refresh();
    } finally { this.busy = false; }
  }
  onBackPress(): boolean {
    if (this.manifestJson) { this.backTick++; return true; }
    if (this.deep) { this.homeBack++; return true; }
    if (this.tab === 1) { this.tab = 0; this.refresh(); return true; }
    return false;
  }
  @Builder navItem(index: number, title: string, icon: Resource) {
    Flex({direction: this.wide ? FlexDirection.Column : FlexDirection.Row, justifyContent: FlexAlign.Center, alignItems: ItemAlign.Center}) {
      SymbolGlyph(icon).fontSize(22).fontColor([this.tab === index ? this.accent() : this.ink()])
      Text(title).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.tab === index ? this.accent() : this.ink()).margin({left:this.wide ? 0 : 7})
    }.width(this.wide ? 58 : 108).height(this.wide ? 68 : 48).borderRadius(this.wide ? 20 : 26)
      .backgroundColor(this.tab === index ? (this.dark() ? '#50372D' : '#F8E7DE') : Color.Transparent)
      .onClick(() => { if (this.tab !== index) { this.deep = false; this.tab = index; this.refresh(); } })
  }
  @Builder rail() {
    Column({space:16}) {
      if (this.tab === 0) {
        Button('＋').fontSize(24).backgroundColor(this.accent()).fontColor(this.dark() ? '#141416' : '#FFFFFF').width(50).height(50).accessibilityText('导入书籍')
          .bindMenu([{value:'导入本地文件',action:()=>{this.importFiles(false);}},{value:'导入图片文件夹',action:()=>{this.importFiles(true);}}])
      }
      Blank()
      this.navItem(0,'书架',$r('sys.symbol.book'))
      this.navItem(1,'书源',$r('sys.symbol.folder'))
      Blank()
      Button('◐').fontSize(24).fontColor(this.ink()).backgroundColor(Color.Transparent).width(50).height(50).accessibilityText('应用外观')
        .bindMenu([{value:'跟随系统',action:()=>{this.theme('system');}},{value:'浅色',action:()=>{this.theme('light');}},{value:'深色',action:()=>{this.theme('dark');}}])
    }.height('100%').width(76).padding({top:20,bottom:20}).backgroundColor(this.dark() ? '#242427' : '#EFEDE8')
  }
  build() {
    Stack({alignContent:Alignment.Bottom}) {
      if (!this.root) {
        Column({space:16}) {
          Image($r('app.media.app_icon')).width(78).height(78).borderRadius(18)
          Text('Reed').fontSize(28).fontWeight(FontWeight.Bold).fontColor(this.ink())
          if (this.failure) { Text(this.failure).fontColor(this.ink()); Button('重试').onClick(()=>{this.start();}) }
          else { LoadingProgress().width(26).color(this.accent()) }
        }.width('100%').height('100%').justifyContent(FlexAlign.Center)
      } else {
        Row() {
          if (this.wide) { this.rail() }
          Column() {
            if (this.tab === 0) {
              Shelf({books:this.books, dark:this.dark(), wide:this.wide, busy:this.busy, appearance:this.appearance,
                indexStatus:this.indexStatus, backTick:this.homeBack, onDepth:(v:boolean)=>{this.deep=v;},
                onOpen:(id:string,hit:string)=>{this.openBook(id,hit);}, onImport:(folder:boolean)=>{this.importFiles(folder);},
                onRefresh:()=>{this.refresh();},onTheme:(v:string)=>{this.theme(v);} })
            } else {
              Sources({dark:this.dark(), wide:this.wide, backTick:this.homeBack, onDepth:(v:boolean)=>{this.deep=v;}})
            }
          }.layoutWeight(1).height('100%')
        }.width('100%').height('100%').visibility(this.manifestJson ? Visibility.Hidden : Visibility.Visible)
        if (!this.wide && !this.manifestJson && !this.deep) {
          Row() {
            this.navItem(0,'书架',$r('sys.symbol.book'))
            this.navItem(1,'书源',$r('sys.symbol.folder'))
          }.padding(6).borderRadius(36).backgroundBlurStyle(BlurStyle.COMPONENT_THICK)
            .backgroundColor(this.dark() ? '#DA262629' : '#E8FFFDF9').shadow({radius:18,color:'#26251A12',offsetY:4}).margin({bottom:14})
        }
        if (this.ids !== '[]' && !this.manifestJson) {
          Indexer({root:this.root,ids:this.ids,onStatus:(s:string)=>{this.indexStatus=s;}})
        }
        if (this.manifestJson) {
          Session({root:this.root,manifestJson:this.manifestJson,handoff:this.handoff,backTick:this.backTick,
            onExit:()=>{this.manifestJson=''; this.handoff=''; this.refresh();}})
        }
      }
    }.width('100%').height('100%').backgroundColor(this.dark() ? '#151517' : '#FAF9F6')
      .onAreaChange((_, area) => { this.wide = Number(area.width) >= 600; })
  }
}
