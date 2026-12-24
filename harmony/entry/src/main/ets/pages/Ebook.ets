import { CoreArgs } from '../Core';
import { webview } from '@kit.ArkWeb';
import { window } from '@kit.ArkUI';
import { util } from '@kit.ArkTS';
import { call, readSettings, Settings, Manifest, Locator, notice, same } from '../Core';
import { ReaderEvents } from './Indexer';

interface Chapter { ratio:number; previous:boolean; next:boolean; label:string; page:number; pages:number }
interface Toc { label:string; href:string; depth:number }
interface Mark { id:string; locator: Locator; excerpt?:string; createdAt:string }
interface Part { section:number; label:string; raw:string }
interface Hit { section:number; start:number; term:string }
interface ReaderCommand {type:string;manifest?:Manifest;settings?:Settings;locator?:Locator|null;hit?:Hit;id?:number;direction?:string;term?:string;value?:number;percentage?:number;href?:string}
interface SearchPick { query:string; hit:Hit }
interface Match { hit:Hit; label:string; excerpt:string }
interface EventData {
  bookId:string; channel:string; type:string; message:string; zone:string; locator:Locator; percentage:number;
  chapter:string; chapterInfo?:Chapter; tocHref:string; href:string; toc:Toc[]; pages:number; zoom:number;
  id:number; batch:Part[]; done:boolean; error:string; canScroll:boolean;
}
function fold(s:string):string { return s.replace(/[\s\u00ad\u200b]+/g,'').replace(/[A-Z]/g,(c:string)=>c.toLowerCase()); }
const COLORS: string[] = ['#FAF9F6','#F4ECD8','#E6EFE8','#141416'];
const THEMES: string[] = ['paper','sepia','sage','dark'];
const FONTS: string[] = ['system','serif','kai','sans'];
const MODES: string[] = ['slide','cover','instant','scrolled'];
const ENCODINGS: string[] = ['utf-8','gb18030','big5','utf-16le','utf-16be'];

@Component
export struct Ebook {
  @Prop manifestJson:string='';
  @Prop initial:string='';
  @Prop root:string='';
  @Prop handoff:string='';
  @Prop @Watch('jump') target:string='';
  @Prop @Watch('back') backTick:number=0;
  @Prop @Watch('foldTurn') turnTick:number=0;
  private lastTurn:number=0;
  private foldTurn():void {this.turn(this.turnTick>this.lastTurn?'next':'previous',false);this.lastTurn=this.turnTick;}
  @StorageProp('systemDark') @Watch('repaint') systemDark:boolean=false;
  onExit:()=>void=()=>{};
  onIntent:()=>void=()=>{};
  onPosition:(raw:string,pct:number)=>void=()=>{};
  @State url:string='';
  @State title:string='';
  @State ready:boolean=false;
  @State failure:string='';
  @State controls:boolean=false;
  @State panel:string='';
  @State pdf:boolean=false;
  @State encoding:string='';
  @State prefs:Settings=new Settings();
  @State wide:boolean=false;
  @State large:boolean=false;
  @State canScroll:boolean=true;
  @State toc:Toc[]=[];
  @State href:string='';
  @State marks:Mark[]=[];
  @State current:string='';
  @State chapter:string='';
  @State info:Chapter|undefined=undefined;
  @State local:boolean=false;
  @State percent:number=0;
  @State drag:number=-1;
  @State pages:number=0;
  @State pageIndex:number=0;
  @State zoom:number=1;
  @State input:string='';
  @State query:string='';
  @State status:string='';
  @State matches:Match[]=[];
  @State selected:number=-1;
  @State limit:number=30;
  @State finding:boolean=false;
  private original:string='';
  private scanId:number=0;
  private controller:webview.WebviewController=new webview.WebviewController();
  private events:ReaderEvents=new ReaderEvents();
  private manifest:Manifest=JSON.parse('{}') as Manifest;
  private channel:string=util.generateRandomUUID();
  private booted:boolean=false;
  private timer:number=-1;
  private debounce:number=-1;
  private leaving:boolean=false;
  private exitTimer:number=-1;
  private loadedHit:boolean=false;
  private writes:Promise<void>=Promise.resolve();
  private readerWindow?:window.Window;
  private savedBars?:window.SystemBarProperties;
  private detached:boolean=false;
  private async attachBars():Promise<void> {
    const context=this.getUIContext().getHostContext();
    if(!context)return;
    try {
      const win=await window.getLastWindow(context);
      if(this.detached)return;
      this.savedBars=win.getWindowSystemBarProperties();
      this.readerWindow=win;
      this.paintBars();
    } catch (_) {}
  }
  private paintBars():void {
    const win=this.readerWindow;
    if(!win)return;
    const paper=this.bg();
    const ink=this.dark()?'#FFFFFF':'#000000';
    win.setWindowBackgroundColor(paper);
    win.setWindowSystemBarProperties({statusBarColor:paper,navigationBarColor:paper,
      statusBarContentColor:ink,navigationBarContentColor:ink}).catch(()=>{});
  }
  private rawSettings():Settings {
    const s=JSON.parse(JSON.stringify(this.prefs)) as Settings;
    if (s.followSystemTheme) s.theme=this.systemDark?'dark':'paper';
    if (!this.wide || s.turnMode==='scrolled') s.layout='single';
    else if (s.layout==='auto') s.layout='double';
    return s;
  }
  private dark():boolean { return this.prefs.followSystemTheme ? this.systemDark : this.prefs.theme==='dark'; }
  private ink():string { return this.dark()?'#F4F1EA':'#26211F'; }
  private bg():string { return this.dark()?'#141416':this.prefs.followSystemTheme?'#FAF9F6':COLORS[THEMES.indexOf(this.prefs.theme)]??'#FAF9F6'; }
  private surface():string { return this.dark()?'#29292D':'#FFFEFB'; }
  private fill():string { return this.dark()?'#3C3B3F':'#F0EEE9'; }
  private accent():string { return this.dark()?'#F4A17A':'#AB4D31'; }
  aboutToAppear():void {
    this.manifest=JSON.parse(this.manifestJson) as Manifest;
    this.title=this.manifest.book.title;
    this.pdf=this.manifest.book.format==='pdf';
    this.encoding=this.manifest.textIndex?.encoding??'';
    this.events.receive=(raw:string)=>{this.receive(raw);};
    this.prepare();
  }
  private async prepare():Promise<void> {
    try {
      this.prefs=await readSettings();
      this.attachBars();
      await this.readMarks();
      this.url=this.root+(this.pdf?'pdf':'reader')+'/index.html?channel='+this.channel+'&bookId='+encodeURIComponent(this.manifest.book.id)+'&platform=android';
      this.arm();
    } catch(e) { this.failure=String(e); }
  }
  private arm():void {
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>{if(!this.ready) this.failure='阅读页面加载超时';},25000);
  }
  aboutToDisappear():void {
    this.detached=true;
    if(this.readerWindow && this.savedBars){
      this.readerWindow.setWindowBackgroundColor('#FFFFFF');
      this.readerWindow.setWindowSystemBarProperties(this.savedBars).catch(()=>{});
    }
    this.readerWindow=undefined;
    clearTimeout(this.timer); clearTimeout(this.debounce); clearTimeout(this.exitTimer);
    this.events.receive=()=>{};
  }
  private send(cmd:ReaderCommand):void {
    this.controller.runJavaScript(`window.reedCommand(${JSON.stringify(cmd)});true`).catch((e:Error)=>{if(!this.leaving)this.failure=e.message;});
  }
  private open(raw:string):void {
    this.ready=false; this.arm();
    const loc: Locator|null=raw?JSON.parse(raw) as Locator:null;
    this.send({type:'open',manifest:this.manifest,settings:this.rawSettings(),locator:loc});
  }
  private receive(raw:string):void {
    try {
      const e=JSON.parse(raw) as EventData;
      if(e.channel!==this.channel||e.bookId!==this.manifest.book.id)return;
      switch(e.type){
        case 'boot': if(!this.booted){this.booted=true;this.open(this.initial);} break;
        case 'password': clearTimeout(this.timer);break;
        case 'ready':
          this.ready=true;this.failure='';this.toc=e.toc??[];this.pages=e.pages??0;this.canScroll=e.canScroll!==false;
          clearTimeout(this.timer);break;
        case 'relocate':
          this.current=JSON.stringify(e.locator);this.percent=e.percentage;this.info=e.chapterInfo;
          this.pageIndex=e.locator.pageIndex??0;this.chapter=e.chapterInfo?.label||e.chapter||this.title;
          this.href=e.tocHref??'';this.onPosition(this.current,this.percent);
          if(this.handoff&&!this.loadedHit){
            this.loadedHit=true; const pick=JSON.parse(this.handoff) as SearchPick;
            this.original=this.current;this.finding=true;this.query=pick.query;this.search(this.query);
            this.send({type:'find-hit',hit:pick.hit});
          }
          break;
        case 'gesture':
          if(this.panel)return;
          if(e.zone==='center'){this.controls=!this.controls;if(this.controls)this.readMarks().catch((err:Error)=>notice(err.message));break;}
          this.turn(e.zone,false);break;
        case 'zoom':this.zoom=e.zoom;break;
        case 'toc-position':this.href=e.href;break;
        case 'find-results':if(e.id===this.scanId)this.results(e);break;
        case 'find-error':notice(e.message);break;
        case 'error':if(!this.ready)this.failure=e.message;else notice(e.message);break;
        case 'scroll-captured':if(this.leaving)this.finish();break;
      }
    } catch(e) { notice(String(e)); }
  }
  private finish():void { clearTimeout(this.exitTimer);this.leaving=false;this.onExit(); }
  private exit():void {
    if(this.leaving)return;
    if(this.ready&&!this.pdf&&this.prefs.turnMode==='scrolled'){
      this.leaving=true;this.exitTimer=setTimeout(()=>this.finish(),1000);this.send({type:'capture-scroll',id:1});
    } else this.finish();
  }
  private back():void {
    if(this.finding){this.endSearch(false);return;}
    if(this.panel){this.panel='';return;}
    if(this.controls){this.controls=false;return;}
    this.exit();
  }
  private jump():void { if(this.target)this.locate(this.target); }
  private async locate(raw:string):Promise<void> {
    const loc=JSON.parse(raw) as Locator;
    if(loc.kind==='txt'&&loc.encoding&&this.encoding!==loc.encoding){await this.changeEncoding(loc.encoding,raw);return;}
    this.send({type:'goTo',locator:loc});
  }
  private async changeEncoding(value:string,remote:string=''):Promise<void> {
    if(!this.current||value===this.encoding)return;
    try {
      const id=this.manifest.book.id;
      const offset=remote?0:await call<number>('remap_txt',{bookId:id,locator:JSON.parse(this.current) as Locator,encoding:value} as CoreArgs);
      const next=await call<Manifest>('get_reader_manifest',{bookId:id,encodingOverride:value} as CoreArgs);
      const loc:Locator={kind:'txt',encoding:value,textVersion:1,utf16Offset:offset};
      this.manifest=next;this.encoding=value;this.open(remote||JSON.stringify(loc));
    } catch(e) { notice(String(e)); }
  }
  private turn(direction:string,byChapter:boolean):void {
    if(!this.ready)return;
    this.onIntent();this.send({type:byChapter?'chapter':'navigate',direction:direction});
  }
  private repaint():void { this.paintBars(); if(this.ready)this.send({type:'appearance',settings:this.rawSettings()}); }
  private save():void {
    this.repaint();
    const snapshot=JSON.parse(JSON.stringify(this.prefs)) as Settings;
    this.writes=this.writes.then(()=>call<void>('save_settings',{settings:snapshot} as CoreArgs)).catch((e:Error)=>notice(e.message));
  }
  private async readMarks():Promise<void> { this.marks=await call<Mark[]>('get_bookmarks',{bookId:this.manifest.book.id} as CoreArgs); }
  private marked():boolean {
    if(!this.current)return false;
    const loc=JSON.parse(this.current) as Locator;
    return this.marks.some((m:Mark)=>same(m.locator,loc));
  }
  private async toggle(raw:string):Promise<void> {
    if(!raw)return;
    try { this.marks=await call<Mark[]>('toggle_bookmark',{bookId:this.manifest.book.id,locator:JSON.parse(raw) as Locator,excerpt:this.chapter} as CoreArgs); }
    catch(e){notice(String(e));}
  }
  private show(value:string):void {
    this.panel=value;this.controls=false;
    if(value==='目录'||value==='书签'){
      this.readMarks().catch((e:Error)=>notice(e.message));
      if(this.pdf)this.send({type:'toc-position'});
    }
    if(value==='全文搜索'&&!this.finding){this.original=this.current;this.finding=true;}
    if(value==='跳页')this.input=String(this.pageIndex+1);
  }
  private search(q:string):void {
    this.query=q;this.selected=-1;this.matches=[];this.limit=30;
    this.scanId++;clearTimeout(this.debounce);this.send({type:'find-clear'});
    const term=fold(q);this.status=term?'搜索中…':'';
    if(term)this.debounce=setTimeout(()=>this.send({type:'find-scan',term:term,id:this.scanId}),200);
  }
  private results(e:EventData):void {
    const term=fold(this.query);if(!term)return;
    const found:Match[]=[];
    for(const part of e.batch??[]){
      const body=fold(part.raw);
      for(let i=body.indexOf(term);i>=0;i=body.indexOf(term,i+term.length)){
        const hit:Hit={section:part.section,start:i,term:term};
        found.push({hit:hit,label:part.label,excerpt:body.slice(Math.max(i-22,0),i+term.length+32)});
      }
    }
    this.matches=this.matches.concat(found);
    if(this.handoff&&this.selected<0){const h=(JSON.parse(this.handoff) as SearchPick).hit;this.selected=this.matches.findIndex((x:Match)=>x.hit.section===h.section&&x.hit.start===h.start&&x.hit.term===h.term);}
    this.status=e.error || (e.done?(this.matches.length?`${this.matches.length} 处匹配`:'未找到可匹配的文字'):`已找到 ${this.matches.length} 处`);
  }
  private pick(index:number):void {
    if(!this.matches.length)return;
    this.selected=(index+this.matches.length)%this.matches.length;this.panel='';this.controls=false;
    this.onIntent();this.send({type:'find-hit',hit:this.matches[this.selected].hit});
  }
  private endSearch(restore:boolean):void {
    clearTimeout(this.debounce);this.scanId++;this.panel='';this.finding=false;this.query='';this.status='';this.selected=-1;this.matches=[];
    this.send({type:'find-clear'});
    if(restore&&this.original){this.onIntent();this.locate(this.original);}
  }
  private ratio():number {return this.drag>=0?this.drag:this.local&&this.info?this.info.ratio:this.percent;}
  @Builder icon(id:Resource,label:string,fn:()=>void) {
    Button({type:ButtonType.Circle}) {
      SymbolGlyph(id).fontSize(22).fontColor([this.ink()])
    }.width(48).height(48).backgroundColor(this.surface()).accessibilityText(label).onClick(fn)
  }
  @Builder action(id:Resource,label:string,fn:()=>void,highlight:boolean=false) {
    Column({space:5}) {
      SymbolGlyph(id).fontSize(22).fontColor([highlight?this.accent():this.ink()])
      Text(label).fontSize(13).fontColor(highlight?this.accent():this.ink())
    }.width('24%').height(60).justifyContent(FlexAlign.Center).onClick(fn)
  }
  @Builder textButton(title:string,fn:()=>void,selected:boolean=false) {
    Button(title).height(44).fontSize(14).backgroundColor(selected?this.accent():this.fill()).fontColor(selected?this.surface():this.ink()).onClick(fn)
  }
  @Builder controlsView() {
    Column() {
      Row() {
        if(this.pdf){
          Text(`第 ${this.pageIndex+1} / ${this.pages} 页  ›`).fontColor(this.accent()).layoutWeight(1).onClick(()=>this.show('跳页'))
          this.icon($r('sys.symbol.minus'),'缩小',()=>this.send({type:'zoom',value:this.zoom-0.25}))
          this.textButton(this.zoom===1?'适合页面':`${Math.round(this.zoom*100)}%`,()=>this.send({type:'zoom',value:1}))
          this.icon($r('sys.symbol.plus'),'放大',()=>this.send({type:'zoom',value:this.zoom+0.25}))
        } else {
          Text(this.chapter+'  ›').fontColor(this.ink()).fontWeight(FontWeight.Medium).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).layoutWeight(1).onClick(()=>this.show('目录'))
          Text((this.local&&this.info?'本章 ':'全书 ')+(100*this.ratio()).toFixed(1)+'%').fontColor(this.accent()).height(40).fontSize(14).onClick(()=>{if(this.info)this.local=!this.local;})
        }
      }.width('100%')
      Row() {
        Text(this.info?'上章':'上页').fontColor(this.ink()).fontSize(14).width(44).height(48).opacity(this.info&&!this.info.previous?0.4:1).onClick(()=>this.turn('previous',!!this.info))
        Slider({value:this.ratio()*10000,min:0,max:10000,step:1}).layoutWeight(1).selectedColor(this.accent()).blockColor(this.accent()).blockSize({width:16,height:16})
          .onChange((v:number,mode:SliderChangeMode)=>{
            if(mode===SliderChangeMode.End||mode===SliderChangeMode.Click){this.onIntent();this.send({type:this.local&&this.info?'chapter':'seek',percentage:v/10000});this.drag=-1;}
            else this.drag=v/10000;
          })
        Text(this.info?'下章':'下页').fontColor(this.ink()).fontSize(14).width(44).height(48).textAlign(TextAlign.End).opacity(this.info&&!this.info.next?0.4:1).onClick(()=>this.turn('next',!!this.info))
      }
      Divider().color(this.fill()).margin({bottom:6})
      Row() {
        this.action($r('sys.symbol.list_bullet'),'目录',()=>this.show('目录'))
        this.action($r('sys.symbol.book'),'书签',()=>this.show('书签'))
        if(this.marked()){
          this.action($r('sys.symbol.bookmark_fill'),'已添加',()=>{this.toggle(this.current);},true)
        } else {
          this.action($r('sys.symbol.bookmark'),'加书签',()=>{this.toggle(this.current);})
        }
        this.action($r('sys.symbol.textformat'),this.pdf?'主题':'排版',()=>this.show(this.pdf?'主题':'排版'))
      }.width('100%').justifyContent(FlexAlign.SpaceBetween)
    }.padding({left:18,right:18,top:10,bottom:10}).width('94%').constraintSize({maxWidth:550}).backgroundColor(this.surface()).borderRadius(26).shadow({radius:18,color:'#24000000'}).margin({bottom:16})
  }
  @Builder segment(titles:string[],active:()=>number,fn:(i:number)=>void) {
    Row() {
      ForEach(titles,(t:string,i:number)=>{
        Text(t).fontSize(13).fontColor(i===active()?this.surface():this.ink()).textAlign(TextAlign.Center).height(42).layoutWeight(1).borderRadius(24)
          .backgroundColor(i===active()?this.accent():Color.Transparent).onClick(()=>fn(i))
      },(t:string)=>t)
    }.padding(4).width('100%').backgroundColor(this.fill()).borderRadius(26)
  }
  @Builder numberControl(font:boolean) {
    Column({space:5}) {
      Text(font?'字号':'行高').fontSize(13).fontColor(this.ink())
      Row() {
        ForEach([-1,0,1],(n:number)=>{
          Text(n===0?(font?String(this.prefs.fontSize):this.prefs.lineHeight.toFixed(2)):n>0?'＋':'−').height(46).fontSize(n===0?15:20).textAlign(TextAlign.Center).fontColor(this.ink()).layoutWeight(1)
            .onClick(()=>{
              if(font)this.prefs.fontSize=Math.min(28,Math.max(14,this.prefs.fontSize+n));
              else this.prefs.lineHeight=Math.min(2.2,Math.max(1.5,Math.round((this.prefs.lineHeight+0.05*n)*100)/100));
              this.save();
            })
        },(n:number)=>String(n))
      }.width('100%').backgroundColor(this.fill()).borderRadius(22)
    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
  }
  @Builder settings() {
    Column({space:16}) {
      Text('阅读主题').fontColor(this.ink()).fontSize(14)
      Row() {
        ForEach(['跟随系统','素纸','暖羊皮','松烟绿','墨夜'],(t:string,i:number)=>{
          Column({space:7}) {
            Text(i===0?'◐':'').fontSize(22).textAlign(TextAlign.Center).width(38).height(38).backgroundColor(i===0?'#EEEEEA':COLORS[i-1]).fontColor('#222222').borderRadius(22)
              .border({width:(this.prefs.followSystemTheme?0:THEMES.indexOf(this.prefs.theme)+1)===i?2:1,color:(this.prefs.followSystemTheme?0:THEMES.indexOf(this.prefs.theme)+1)===i?this.accent():'#50888888'})
            Text(t).fontSize(12).fontColor(this.ink())
          }.layoutWeight(1).onClick(()=>{this.prefs.followSystemTheme=i===0;if(i)this.prefs.theme=THEMES[i-1];this.save();})
        },(t:string)=>t)
      }.width('100%')
      if(!this.pdf&&this.canScroll){
        Row(){Text('正文字体').fontSize(14).fontColor(this.ink());Blank();Text('加粗').fontSize(13).fontColor(this.ink());Toggle({type:ToggleType.Switch,isOn:this.prefs.fontBold}).selectedColor(this.accent()).onChange((value:boolean)=>{this.prefs.fontBold=value;this.save();})}.width('100%')
        this.segment(['系统字体','宋体','楷体','黑体'],()=>FONTS.indexOf(this.prefs.fontFamily),(i:number)=>{this.prefs.fontFamily=FONTS[i];this.save();})
        Row({space:12}){this.numberControl(true);this.numberControl(false)}.width('100%')
        Text('翻页模式').fontColor(this.ink()).fontSize(14)
        this.segment(['平移','覆盖','无动画','连续滚动'],()=>MODES.indexOf(this.prefs.turnMode),(i:number)=>{this.prefs.turnMode=MODES[i];this.save();})
        if(this.wide&&this.prefs.turnMode!=='scrolled'){
          Text('页面栏数').fontColor(this.ink()).fontSize(14)
          this.segment(['单栏','双栏'],()=>this.prefs.layout==='single'?0:1,(i:number)=>{this.prefs.layout=i?'double':'single';this.save();})
        }
        if(this.encoding){
          Text('文本编码').fontColor(this.ink()).fontSize(14)
          this.segment(['UTF-8','GB18030','BIG5','UTF-16LE','UTF-16BE'],()=>ENCODINGS.indexOf(this.encoding),(i:number)=>{this.onIntent();this.changeEncoding(ENCODINGS[i]);})
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({bottom:20})
  }
  @Builder contents() {
    Column({space:12}) {
      this.segment(['目录','书签'],()=>this.panel==='书签'?1:0,(i:number)=>{this.panel=i?'书签':'目录';})
      if(this.panel==='目录'){
        if(!this.toc.length){Text('暂无目录').fontColor(this.ink())}
        List(){
          ForEach(this.toc,(item:Toc)=>{
            ListItem(){
              Row(){
                Text(item.label).fontSize(16).fontColor(item.href===this.href?this.accent():this.ink()).layoutWeight(1).margin({left:Math.min(item.depth,5)*13})
                if(item.href===this.href){Text('正在读').fontColor(this.accent()).fontSize(13)}
              }.width('100%').constraintSize({minHeight:55}).onClick(()=>{this.panel='';this.onIntent();this.send({type:'toc',href:item.href});})
            }
          },(item:Toc,i:number)=>String(i)+item.href)
        }.layoutWeight(1).width('100%')
      } else {
        if(!this.marks.length){Text('还没有书签').fontColor(this.ink())}
        List(){
          ForEach(this.marks,(m:Mark)=>{
            ListItem(){
              Row(){
                Column({space:4}){
                  Text(m.excerpt||'书签').fontColor(this.ink()).maxLines(2)
                  Text(m.createdAt.slice(0,10)).fontColor(this.accent()).fontSize(12)
                }.alignItems(HorizontalAlign.Start).layoutWeight(1).onClick(()=>{this.panel='';this.onIntent();this.locate(JSON.stringify(m.locator));})
                this.icon($r('sys.symbol.trash'),'移除书签',()=>{this.toggle(JSON.stringify(m.locator));})
              }.width('100%').padding({top:6,bottom:6})
            }
          },(m:Mark)=>m.id)
        }.layoutWeight(1).width('100%')
      }
    }.layoutWeight(1).width('100%')
  }
  @Builder find() {
    TextInput({text:this.query,placeholder:'搜索本书正文'}).fontColor(this.ink()).backgroundColor(this.fill()).onChange((s:string)=>this.search(s)).defaultFocus(true)
    Text(this.status).fontSize(13).fontColor(this.accent()).margin({top:10,bottom:10})
    List(){
      ForEach(this.matches.slice(0,this.limit),(m:Match,i:number)=>{
        ListItem(){
          Column({space:5}){
            Text(m.label).fontColor(this.accent()).fontSize(13)
            Text(m.excerpt).fontSize(15).fontColor(this.ink()).maxLines(3)
          }.width('100%').padding({top:10,bottom:10}).alignItems(HorizontalAlign.Start).onClick(()=>this.pick(i))
        }
      },(m:Match)=>JSON.stringify(m.hit))
      if(this.matches.length>this.limit){ListItem(){this.textButton('更多匹配',()=>{this.limit+=30;})}}
    }.layoutWeight(1).width('100%')
  }
  @Builder sheet() {
    Column({space:10}) {
      Row() {
        Text(this.panel).fontColor(this.ink()).fontSize(21).fontWeight(FontWeight.Bold).layoutWeight(1)
        this.icon($r('sys.symbol.xmark'),'关闭',()=>this.back())
      }.width('100%')
      if(this.panel==='目录'||this.panel==='书签'){this.contents()}
      else if(this.panel==='全文搜索'){this.find()}
      else if(this.panel==='跳页'){
        TextInput({text:this.input,placeholder:`1 – ${this.pages}`}).type(InputType.Number).fontColor(this.ink()).backgroundColor(this.fill()).onChange((v:string)=>{this.input=v;})
        this.textButton('跳转',()=>{const n=Number(this.input);if(Number.isInteger(n)&&n>=1&&n<=this.pages){this.panel='';this.onIntent();this.send({type:'goTo',locator:{kind:'pdf',pageIndex:n-1} as Locator});}else notice(`请输入 1 到 ${this.pages} 之间的页码`);},true)
      } else {Scroll(){this.settings()}.layoutWeight(1).width('100%')}
    }.width(this.wide?360:'100%').height(this.panel==='跳页'?230:this.wide?'100%':this.pdf&&this.panel==='主题'?'35%':'76%')
      .padding(19).borderRadius({topLeft:28,topRight:this.wide?0:28}).backgroundColor(this.surface()).shadow({radius:16,color:'#22000000'})
  }
  build() {
    Stack({alignContent:Alignment.Bottom}) {
      if(this.url){
        Web({src:this.url,controller:this.controller}).width('100%').height('100%').fileAccess(false).zoomAccess(false).backgroundColor(this.bg())
          .javaScriptProxy({object:this.events,name:'ReedEvents',methodList:['post'],controller:this.controller})
          .onLoadIntercept((e)=>{
            const url=e.data.getRequestUrl();
            return !url.startsWith(this.root)&&!url.startsWith('blob:')&&!url.startsWith('data:')&&url!=='about:blank';
          })
          .onTouch((e:TouchEvent)=>{if(e.type===TouchType.Move)this.onIntent();})
          .onRenderExited(()=>{this.failure='阅读进程已退出，请返回书架重新打开';})
      }
      if(this.failure){
        Column({space:22}){Text(this.failure).fontColor(this.ink());this.textButton('返回书架',()=>this.exit(),true)}.padding(30).width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(this.bg())
      } else if(this.controls||!this.ready){
        Row(){
          this.icon($r('sys.symbol.chevron_left'),'返回书架',()=>this.exit())
          Text(this.title).fontSize(16).fontColor(this.ink()).padding({left:18,right:18,top:9,bottom:9}).borderRadius(26).backgroundColor(this.surface()).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).constraintSize({maxWidth:'65%'})
          this.icon($r('sys.symbol.magnifyingglass'),'全文搜索',()=>{if(this.ready)this.show('全文搜索');})
        }.width('94%').justifyContent(FlexAlign.SpaceBetween).position({x:'3%',y:10})
        if(this.ready){this.controlsView()}
      } else if(this.finding&&!this.panel){
        Row(){
          this.textButton('返回原位置',()=>this.endSearch(true))
          Text(`${this.query}  ${this.selected+1}/${this.matches.length}`).layoutWeight(1).fontColor(this.ink()).maxLines(1).fontSize(13).onClick(()=>this.show('全文搜索'))
          this.icon($r('sys.symbol.chevron_up'),'上一个匹配',()=>this.pick(this.selected-1))
          this.icon($r('sys.symbol.chevron_down'),'下一个匹配',()=>this.pick(this.selected+1))
          this.icon($r('sys.symbol.xmark'),'结束搜索',()=>this.endSearch(false))
        }.width('96%').backgroundColor(this.surface()).padding(7).margin({bottom:12}).borderRadius(28)
      }
      if(this.panel){
        Stack({alignContent:this.wide?Alignment.End:Alignment.Bottom}){
          Column().width('100%').height('100%').backgroundColor('#40231E18').onClick(()=>{if(this.finding)this.endSearch(false);else this.panel='';})
          this.sheet()
        }.width('100%').height('100%')
      }
    }.width('100%').height('100%').backgroundColor(this.bg()).onAreaChange((_,area)=>{const wide=Number(area.width)>=800;if(this.wide!==wide){this.wide=wide;this.repaint();}this.large=Number(area.width)>=1080;})
  }
}
