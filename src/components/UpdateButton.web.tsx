import { useEffect, useRef, useState } from 'react';
import { desktop, desktopAvailable } from '../adapters/desktop';
import { finishDesktopSession } from '../store/desktop-exit';

type Offer = NonNullable<Awaited<ReturnType<typeof desktop.checkAppUpdate>>>;

export default function UpdateButton() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [available, setAvailable] = useState(false);
  const [offer, setOffer] = useState<Offer|null>(null);
  const [downloaded, setDownloaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(()=>{
    if (!desktopAvailable()) return;
    let active = true;
    void desktop.appUpdateAvailable().then(value=>{if(active)setAvailable(value);}).catch(()=>{});
    return ()=>{active=false;};
  },[]);

  async function run(status: string, work: () => Promise<void>) {
    setBusy(true);setMessage(status);
    try { await work(); }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  if (!available) return null;
  return <>
    <button className="pr-button" disabled={busy} onClick={()=>{
      setOffer(null);setDownloaded(false);dialog.current?.showModal();
      void run('检查中…', async()=>{const result=await desktop.checkAppUpdate();setOffer(result);setMessage(result?'':'已是最新版本');});
    }}>检查更新</button>
    <dialog ref={dialog} aria-labelledby="update-title" onCancel={event=>{if(busy)event.preventDefault();}}
      style={{color:'var(--text)',background:'var(--bg)',border:'1px solid var(--border)',borderRadius:12,width:'min(440px, 90vw)',padding:20}}>
      <h2 id="update-title" style={{fontSize:18,marginTop:0}}>{offer?`更新到 ${offer.version}`:'检查更新'}</h2>
      {offer?.notes?<p style={{whiteSpace:'pre-wrap'}}>{offer.notes}</p>:null}
      {message?<p role="status">{message}</p>:null}
      <div className="pr-toolbar" style={{justifyContent:'flex-end'}}>
        <button className="pr-button" disabled={busy} onClick={()=>dialog.current?.close()}>关闭</button>
        {offer&&!downloaded?<button className="pr-button primary" disabled={busy} onClick={()=>void run('正在下载并校验…',async()=>{await desktop.downloadAppUpdate(offer.version);setDownloaded(true);setMessage('已下载，可以安装。');})}>下载更新</button>:null}
        {offer&&downloaded?<button className="pr-button primary" disabled={busy} onClick={()=>void run('正在保存阅读记录…',async()=>{await finishDesktopSession(()=>desktop.installAppUpdate(offer.version),true);})}>安装并重启</button>:null}
      </div>
    </dialog>
  </>;
}
