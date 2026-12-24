import { taskpool } from '@kit.ArkTS';
import { call as nativeCall, open } from 'libreed.so';

export interface Locator {
  kind: string; cfi?: string; pageIndex?: number; pageName?: string; withinPage?: number;
  utf16Offset?: number; encoding?: string; textVersion?: number;
}
export interface ProgressInfo { locator: Locator; percentage: number; updatedAt: string; sequence: number }
export interface CloudState {
  state: string; localAvailable: boolean; remoteAvailable: boolean; indexed: boolean;
  progress: number | null; error: string | null;
}
export interface Book {
  id: string; title: string; author: string | null; format: string; mediaType: string;
  coverPath: string | null; coverUrl?: string; byteSize: number; addedAt: string; contentHash: string | null;
  lastReadAt: string | null; progress: ProgressInfo | null; cloud?: CloudState;
}
export interface Manifest { book: Book; resourceBaseUrl: string; textIndex?: TextInfo }
interface TextInfo { encoding: string; totalUtf16Units: number }
export class Settings {
  theme: string = 'paper'; appAppearance: string = 'system'; followSystemTheme: boolean = false;
  fontFamily: string = 'serif'; fontSize: number = 18; lineHeight: number = 1.8; fontBold: boolean = false;
  layout: string = 'auto'; turnMode: string = 'slide'; comicMode: string = 'double'; comicDirection: string = 'rtl';
  comicDirectionOverrides?: Record<string, string>;
}
interface Envelope<T> { ok: boolean; value: T; error?: string }
@Concurrent
function execute(cmd: string, args: string): string { return nativeCall(cmd, args); }
@Concurrent
function init(root: string, name: string): string { return open(root, name); }
export async function initialize(root: string, name: string): Promise<string> {
  const url = await taskpool.execute(init, root, name) as string;
  if (!url.startsWith('http://127.0.0.1:')) throw new Error(url || '书库打开失败');
  AppStorage.setOrCreate('coreReady', true);
  return url;
}
export async function call<T>(command: string, args: Object = {} as Record<string,string>): Promise<T> {
  const raw = await taskpool.execute(execute, command, JSON.stringify(args)) as string;
  const result = JSON.parse(raw) as Envelope<T>;
  if (!result.ok) throw new Error(result.error || '书库操作失败');
  return result.value;
}
export async function readSettings(): Promise<Settings> {
  const saved = await call<Settings | null>('get_settings');
  const settings = new Settings();
  if (saved) return saved;
  return settings;
}
export function same(a: Locator, b: Locator): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'epub') return a.cfi === b.cfi;
  if (a.kind === 'txt') return a.encoding === b.encoding && a.utf16Offset === b.utf16Offset && a.textVersion === b.textVersion;
  return a.pageIndex === b.pageIndex && (a.kind === 'pdf' || (a.pageName === b.pageName && Math.abs((a.withinPage ?? 0) - (b.withinPage ?? 0)) < 0.0001));
}
export function notice(text: string): void { AppStorage.setOrCreate('notice', text); }

export interface CoreArgs {bookId?:string; paths?:string[]; ids?:string[]; book?:string; stamp?:string; parts?:Object[]; done?:boolean; settings?:Settings; locator?:Locator; percentage?:number; deviceId?:string; sequence?:number; observed?:Record<string,number>; automatic?:boolean; encoding?:string; encodingOverride?:string; excerpt?:string}
