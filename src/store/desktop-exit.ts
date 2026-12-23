import { desktop } from '../adapters/desktop';
import { captureActiveScroll, progressWriter } from './progress';
import { flushSettings, useReaderStore } from './reader';

let exiting = false;
export const desktopExiting = () => exiting;

/** Share the same disk barrier between closing the window and Windows updater exit. */
export async function finishDesktopSession(exit: () => Promise<void>, updating = false) {
  if (exiting) return;
  if (updating && useReaderStore.getState().busy) throw new Error('正在导入书籍，请完成后再安装更新');
  exiting = true;
  const surface = document.getElementById('root');
  surface?.setAttribute('inert', '');
  try {
    await captureActiveScroll();
    await Promise.all([progressWriter.flush(), flushSettings()]);
    await progressWriter.flush();
    await flushSettings();
    await desktop.setActiveBook(null).catch(() => {});
    await exit();
  } finally {
    surface?.removeAttribute('inert');
    exiting = false;
  }
}
