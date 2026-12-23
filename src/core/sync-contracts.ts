import type { BookFormat, BookHash, BookSyncSnapshot } from '../../src/shared/data-contracts';

/** Network DTOs mirror library_model.rs. UI LibraryBook is deliberately a different shape. */
export type ContentRef = { kind: 'managed'; manifest: string } | { kind: 'direct'; path: string; directory: boolean };

export interface ContentObject {
  path: string;
  size: number;
  sha256: string;
  name?: string; // Folder relative name, independent of the content-addressed storage object path.
}
export interface ContentManifest {
  schemaVersion: 2;
  hash: BookHash;
  kind: 'file' | 'folder';
  name: string;
  byteSize: number;
  objects: ContentObject[];
}
export interface CatalogEntry {
  id: string;
  hash: BookHash;
  rev: number;
  removed: boolean;
  ready: boolean;
  title: string;
  author: string | null;
  format: BookFormat;
  mediaType: 'ebook' | 'comic';
  byteSize: number;
  cover: string | null;
  seriesId: string | null;
  volumeIndex: number | null;
  content: ContentRef | null;
  record: BookSyncSnapshot | null;
}
export interface CatalogIndex {
  schemaVersion: 2;
  deviceId: string;
  deviceName: string;
  sequence: number;
  generatedAt: string;
  shards: Record<string, { sequence: number }>;
}
export interface CatalogShard {
  schemaVersion: 2;
  deviceId: string;
  deviceName: string;
  shard: string;
  sequence: number;
  generatedAt: string;
  entries: CatalogEntry[];
}

/** Protocol path utility, not another sync engine; identical vectors are consumed by Rust tests. */
export function immutableRevisionPath(base: string, sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence <= 0) throw new Error('同步修订序号无效');
  const index = sequence - 1;
  return `${base.replace(/\/+$/, '')}/${Math.floor(index / 65536)}/${Math.floor(index / 256) % 256}/${sequence}.json`;
}
