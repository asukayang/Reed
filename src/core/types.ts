import type { Book, Bookmark, ComicPageMeta, LocalProgress, Locator, ReaderTheme, TextIndex, TxtEncoding } from '../../src/shared/data-contracts';
export type { Book, Bookmark, ComicPageMeta, LocalProgress, Locator, ReaderTheme, TextIndex, TxtEncoding };

export type CloudStateKind = 'local' | 'uploadPending' | 'uploading' | 'cloud' | 'downloading' | 'ready' | 'error';
export interface CloudState {
  state: CloudStateKind;
  localAvailable: boolean;
  remoteAvailable: boolean;
  indexed: boolean;
  progress: number | null; // 正文传输 0..1，不是阅读百分比
  error: string | null;
}
export interface LibraryBook extends Book { progress: LocalProgress | null; byteSize: number; cloud?: CloudState }
export interface ImportReport { imported: LibraryBook[]; errors: { path: string; message: string }[] }
export interface ImportSelection { paths: string[]; errors: ImportReport['errors'] }
export interface ReaderManifest {
  book: LibraryBook;
  resourceBaseUrl: string;
  entries?: { name: string; size: number }[];
  pages?: ComicPageMeta[];
  comicDirection?: 'rtl' | 'ltr'; // 图片EPUB声明的阅读方向
  textIndex?: TextIndex;
}
export interface ReaderSettings {
  theme: ReaderTheme;
  appAppearance?: 'system' | 'dark' | 'light';
  followSystemTheme?: boolean;
  fontFamily: 'system' | 'serif' | 'kai' | 'sans' | 'sourceHan' | 'wenKai';
  fontBold?: boolean;
  fontSize: number;
  lineHeight: number;
  layout: 'auto' | 'single' | 'double' | 'scrolled';
  turnMode?: 'slide' | 'cover' | 'instant' | 'scrolled';
  comicMode: 'single' | 'double' | 'webtoon';
  comicDirection: 'rtl' | 'ltr';
  comicDirectionOverrides?: Record<string, 'rtl' | 'ltr'>;
}
export const DEFAULT_SETTINGS: ReaderSettings = { theme:'paper',fontFamily:'serif',fontSize:17,lineHeight:1.85,layout:'auto',comicMode:'double',comicDirection:'rtl' };
export interface EbookReaderProps {
  book: LibraryBook;
  manifest: ReaderManifest;
  initialProgress: LocalProgress | null;
  settings: ReaderSettings;
  onSettingsChange(patch: Partial<ReaderSettings>): void;
  onEncodingChange?(encoding: TxtEncoding, locator?: Locator): void;
  onProgress(locator: Locator, percentage: number): void;
  onNavigationIntent?(): void;
  bookmarks: Bookmark[];
  onToggleBookmark(locator: Locator, label?: string): void;
  onBack(): void;
  onEscape?(): void;
  onError(message: string): void;
}

/* Native IPC contract (camelCase arguments / return fields):
list_books() -> LibraryBook[]
get_book({bookId}) -> LibraryBook
import_paths({paths:string[]}) -> ImportReport (directories: image book or recursive import)
remove_book({bookId}) -> void (NEVER delete source files)
get_reader_manifest({bookId,encodingOverride:TxtEncoding|null}) -> ReaderManifest
  EPUB entries = ZIP entries, fetched via resourceBaseUrl + encode each path segment.
  TXT textIndex; GET resourceBaseUrl + '_text/<encoding>/<chapterIndex>' returns raw normalized chapter UTF-8 text.
  Comic pages entries; resourceBaseUrl + encoded entryName; optional ?width=1600 for bounded display-size resource.
  PDF uses resourceBaseUrl + '_document.pdf', fetched with bounded byte Range; book.byteSize gives document length.
save_progress({bookId,locator,percentage}) -> LocalProgress (native timestamp+sequence)
get_bookmarks({bookId}) -> Bookmark[]
toggle_bookmark({bookId,locator,excerpt:string|null}) -> Bookmark[]
get_settings() -> Partial<ReaderSettings> | null
save_settings({settings:ReaderSettings}) -> void
update_book_metadata({bookId,title:string|null,author:string|null}) -> void
set_book_cover({bookId,entryName:string}) -> void
 */
