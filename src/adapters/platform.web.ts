import { desktop, desktopAvailable, chooseFiles } from './desktop';
import type { ReaderClient } from './reader-client';
import type { ImportSelection } from '../core/types';

export const readerEnvironment: 'web' | 'native' = 'web';
export const readerPlatform: ReaderClient = desktop;
export const readerAvailable = desktopAvailable;
export { chooseFiles };
export async function chooseFileSelection(directory = false): Promise<ImportSelection> {
  return { paths: await chooseFiles(directory), errors: [] };
}
export { resourceUrl } from '../core/resource-url';
export async function initializeReaderPlatform(): Promise<void> { /* Tauri initializes its backend before the page. */ }
export async function setReaderForeground(_active: boolean): Promise<void> { /* Desktop services own their lifecycle. */ }
export async function subscribeReaderEvent(event: string, listener: () => void): Promise<() => void> {
  if (!desktopAvailable()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen(event, listener);
}
export function getReaderAssetUrl(path: string): string { return '/' + path.replace(/^\/+/, ''); }
