import { readerPlatform as desktop } from '../adapters/platform';
import { ProgressWriter } from '../core/progress-writer';
import { useReaderStore } from './reader';
export const progressWriter=new ProgressWriter((id,locator,percentage)=>desktop.saveProgress(id,locator,percentage),error=>useReaderStore.setState({error:`阅读进度未保存：${String(error)}`}));

let captureScroll: (()=>Promise<void>)|undefined;
export function registerScrollCapture(capture: ()=>Promise<void>) {
  captureScroll=capture;
  return ()=>{if(captureScroll===capture)captureScroll=undefined;};
}
export async function captureActiveScroll() { await captureScroll?.(); }
