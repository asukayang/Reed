import type { Locator, ReaderTheme, TxtEncoding } from '../../core/types';

export type TocEntry = { label: string; href: string; depth: number };
export { chapterText, previewChapter, type ChapterInfo, type SectionHint } from '../../core/chapter';
export type EbookPanel = 'toc' | 'bookmarks' | 'appearance' | null;
export type ReaderLocator = Exclude<Locator, { kind: 'comic' }>;
export type PasswordState = 'none' | 'prompt' | 'retry' | 'submitting';

export const AUTO_HIDE_MS = 3200;
export const TXT_ENCODINGS: readonly TxtEncoding[] = ['utf-8', 'gb18030', 'big5', 'utf-16le', 'utf-16be'];

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const isEncoding = (value: unknown): value is TxtEncoding => TXT_ENCODINGS.includes(value as TxtEncoding);

export const dangerColor = (theme: ReaderTheme) => (theme === 'dark' ? '#FF9586' : '#AF3B2D');

export const sameLocator = (a: Locator | null, b: Locator) =>
  a?.kind === b.kind &&
  (a.kind === 'epub' && b.kind === 'epub'
    ? a.cfi === b.cfi
    : a.kind === 'pdf' && b.kind === 'pdf'
      ? a.pageIndex === b.pageIndex
      : a.kind === 'txt' && b.kind === 'txt'
        ? a.utf16Offset === b.utf16Offset && a.encoding === b.encoding && a.textVersion === b.textVersion
        : false);

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 引擎上报的定位按类型逐字段核对；形状不对当作没有定位，不写入进度。 */
export function toLocator(value: unknown): ReaderLocator | null {
  const item = asRecord(value);
  if (!item || typeof item.kind !== 'string') return null;
  switch (item.kind) {
    case 'epub':
      return typeof item.cfi === 'string' ? { kind: 'epub', cfi: item.cfi } : null;
    case 'pdf':
      return isFiniteNumber(item.pageIndex) ? { kind: 'pdf', pageIndex: item.pageIndex } : null;
    case 'txt':
      return isFiniteNumber(item.utf16Offset) && isEncoding(item.encoding) && item.textVersion === 1
        ? { kind: 'txt', utf16Offset: item.utf16Offset, encoding: item.encoding, textVersion: 1 }
        : null;
    default:
      return null;
  }
}

export function toToc(value: unknown): TocEntry[] {
  if (!Array.isArray(value)) return [];
  const list: TocEntry[] = [];
  for (const raw of value) {
    const item = asRecord(raw);
    if (item && typeof item.label === 'string' && typeof item.href === 'string' && isFiniteNumber(item.depth)) {
      list.push({ label: item.label, href: item.href, depth: item.depth });
    }
  }
  return list;
}

export const locatorText = (at: Locator) =>
  at.kind === 'txt'
    ? `${at.encoding.toUpperCase()} · 字符 ${at.utf16Offset}`
    : at.kind === 'pdf'
      ? `PDF · 第 ${at.pageIndex + 1} 页`
      : 'EPUB 定位';
