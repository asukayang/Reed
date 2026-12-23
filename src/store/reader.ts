import { Platform } from 'react-native';
import { create } from 'zustand';
import { readerPlatform as desktop, readerAvailable as desktopAvailable, initializeReaderPlatform, readerEnvironment } from '../adapters/platform';
import { retainCloudCovers } from '../core/shelf-download';
import { DEFAULT_SETTINGS, type ImportReport, type LibraryBook, type ReaderSettings } from '../core/types';
interface State {
  books: LibraryBook[]; settings:ReaderSettings; busy:boolean; error:string|null; ready:boolean;
  initialize():Promise<void>; refresh():Promise<void>; importPaths(paths:string[],selectionErrors?:ImportReport['errors']):Promise<void>;
  updateSettings(patch:Partial<ReaderSettings>):void; dismissError():void;
}
const initialSettings: ReaderSettings = readerEnvironment === 'native'
  ? { ...DEFAULT_SETTINGS, fontFamily: 'system', fontSize: 18, lineHeight: 2.0,
      appAppearance: 'system', followSystemTheme: true }
  : DEFAULT_SETTINGS;
let initializing:Promise<void>|null = null;
let settingsWrites:Promise<unknown> = Promise.resolve();
let settingsError:unknown=null;
const waitingImports:string[]=[];
const waitingImportErrors:ImportReport['errors']=[];
export async function flushSettings(){while(true){const current=settingsWrites;await current;if(current===settingsWrites){if(settingsError)throw settingsError;return;}}}
export const useReaderStore = create<State>((set,get)=>({
  books:[],settings:initialSettings,busy:false,error:null,ready:false,
  async initialize(){
    if(initializing) return initializing;
    initializing = (async()=>{
      if(!desktopAvailable()){set({ready:true});return;}
      try {
        await initializeReaderPlatform();
        // A failed shelf refresh must not discard preferences loaded from disk.
        const [books,saved]=await Promise.allSettled([desktop.listBooks(),desktop.settings()]);
        const settings={...initialSettings,...(saved.status==='fulfilled'?saved.value:null)};
        if(readerEnvironment==='native') {
          // Existing mobile records only stored the manually chosen reading paper.
          if (saved.status === 'fulfilled' && saved.value?.theme) {
            settings.followSystemTheme = saved.value.followSystemTheme ?? false;
          }
          settings.turnMode ??= settings.layout==='scrolled'?'scrolled':'slide';
          if (Platform.OS !== 'android') settings.layout='single';
        } else if (!settings.appAppearance) {
          settings.appAppearance = saved.status === 'fulfilled' && saved.value?.theme
            ? (settings.theme === 'dark' ? 'dark' : 'light') : 'system';
        }
        set({books:books.status==='fulfilled'?books.value:[],settings,ready:true,
          error:saved.status==='rejected'?String(saved.reason):books.status==='rejected'?String(books.reason):null});
      }
      catch(error){set({error:String(error),ready:true});}
    })();
    return initializing;
  },
  async refresh(){
    try {
      const books = await desktop.listBooks();
      set({ books: readerEnvironment === 'native' ? retainCloudCovers(get().books, books) : books });
    } catch(error){set({error:String(error)});}
  },
  async importPaths(paths,selectionErrors=[]){
    if(!paths.length&&!selectionErrors.length)return;
    if(get().busy){waitingImports.push(...paths);waitingImportErrors.push(...selectionErrors);return;}
    set({busy:true,error:null});
    try {const report=paths.length?await desktop.importPaths(paths):{imported:[],errors:[]};await get().refresh();const errors=[...selectionErrors,...report.errors];set({error:errors.length?errors.map(item=>`${item.path.split(/[\\/]/).pop()}：${item.message}`).join('\n'):null});}
    catch(error){set({error:String(error)});}
    finally{set({busy:false});if(waitingImports.length||waitingImportErrors.length)void get().importPaths(waitingImports.splice(0),waitingImportErrors.splice(0));}
  },
  updateSettings(patch){if(!get().ready)return;const settings={...get().settings,...patch};set({settings});if(desktopAvailable()) settingsWrites=settingsWrites.catch(()=>{}).then(()=>desktop.saveSettings(settings)).then(()=>{settingsError=null;}).catch(error=>{settingsError=error;set({error:String(error)});});},
  dismissError(){set({error:null});},
}));
