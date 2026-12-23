import type { Book, LibraryBook } from './types';

export const COVER_REVEAL_MS = 180;

// An imported copy can replace the cloud placeholder before its own cover is ready.
export function retainCloudCovers(before: LibraryBook[], next: LibraryBook[]) {
  const cached = new Map(before.flatMap(book => book.contentHash && book.coverPath?.includes('/_cloud-cover/')
    ? [[book.contentHash, book.coverPath] as const] : []));
  return next.map(book => {
    const coverPath = !book.coverPath && book.contentHash && cached.get(book.contentHash);
    return coverPath ? { ...book, coverPath } : book;
  });
}

export function needsDownload(book: LibraryBook) {
  return book.cloud?.localAvailable === false || book.id.startsWith('cloud:');
}

export function createShelfDownloads(ensure: (id: string) => Promise<Book>, refresh: () => Promise<void>,
  navigate: (book: Book) => void, report: (error: unknown) => void, finishReveal?: () => Promise<void>) {
  const pending = new Map<string, Promise<void>>();
  let requested: string | undefined;
  return {
    leave() { requested = undefined; },
    select(book: LibraryBook, open: boolean) {
      if (open) requested = book.id;
      if (!needsDownload(book)) {
        if (open) { requested = undefined; navigate(book); }
        return;
      }
      const previous = pending.get(book.id);
      if (previous) return previous;
      const task = ensure(book.id).then(async local => {
        await refresh();
        if (requested === book.id && finishReveal) await finishReveal();
        // Cloud placeholders can turn into a different id or even a different media type.
        if (requested === book.id) navigate(local);
      }).catch(async error => {
        await refresh();
        report(error);
      }).finally(() => {
        pending.delete(book.id);
        if (requested === book.id) requested = undefined;
      });
      pending.set(book.id, task);
      return task;
    },
  };
}
