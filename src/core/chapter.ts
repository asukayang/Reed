export type ChapterInfo = { page: number; pages: number; columns?: number; ratio: number; previous: boolean; next: boolean; label: string };
export type SectionHint = { start: number; label: string; hints?: SectionHint[] };
export function previewChapter(sections: SectionHint[], ratio: number): string {
  let lo = 0, hi = sections.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sections[mid].start <= ratio + Number.EPSILON) lo = mid + 1;
    else hi = mid;
  }
  const section = sections[Math.max(0, lo - 1)];
  return section?.hints?.length ? previewChapter(section.hints, ratio) : section?.label ?? '';
}
export function chapterText(info: ChapterInfo, ratio = info.ratio) {
  if (!info.pages) return `本章 ${Math.round(ratio * 100)}%`;
  const spread = Math.round(ratio * (info.pages - 1));
  if (!info.columns) return `${spread + 1} / ${info.pages}`;
  const first = spread * 2 + 1;
  return `${first < info.columns ? `${first}–${first + 1}` : first} / ${info.columns}`;
}
