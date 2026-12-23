import { useEffect, useRef, useState } from 'react';
import { router } from 'expo-router';
import { chooseFiles, desktop } from '../adapters/desktop';
import { useReaderStore } from '../store/reader';
import { useDavStore } from '../store/dav';
import { formatBytes, isDownloadableFile, type BookCache, type DavEntry, type DavSource, type DownloadTask, type LibraryStatus, type SaveDavSource, type SyncStatus, type SyncTarget } from '../core/webdav-types';
import './Sources.css';

const STATUS_LABEL: Record<DownloadTask['status'], string> = {
  queued: '排队中', downloading: '下载中', indexing: '校验/索引中',
  completed: '已完成', failed: '失败', cancelled: '已取消',
};
const SYNC_LABEL: Record<SyncStatus['state'], string> = {
  disabled: '未启用', pending: '待同步', syncing: '同步中', synced: '已同步', error: '同步失败',
};
const SCAN_LABEL: Record<LibraryStatus['scanState'], string> = {
  idle: '待扫描', running: '扫描中', complete: '扫描完成', error: '扫描失败',
};

// 统一捕获 async 按钮的 rejection，避免 UnhandledPromiseRejection。
function run(promise: Promise<unknown>) { void promise.catch(e => useDavStore.setState({ error: String(e) })); }

function normPath(path: string): string { return path.replace(/\/+$/, ''); }
function parentPath(path: string): string {
  const trimmed = normPath(path);
  const idx = trimmed.lastIndexOf('/');
  return idx < 0 ? '' : trimmed.slice(0, idx);
}

function SourceForm({ initial, onDone, onCancel }: { initial: SaveDavSource | null; onDone: () => void; onCancel: () => void }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [endpointUrl, setEndpointUrl] = useState(initial?.endpointUrl ?? '');
  const [username, setUsername] = useState(initial?.username ?? '');
  const [password, setPassword] = useState('');
  const [rootPath, setRootPath] = useState(initial?.rootPath ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setBusy(true); setError(null);
    try {
      await useDavStore.getState().saveSource({
        id: initial?.id ?? null, name, endpointUrl, username, rootPath,
        password: password === '' ? null : password,
      });
      onDone();
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return <div className="dav-form">
    <label>名称<input value={name} onChange={e => setName(e.target.value)} placeholder="例如：坚果云" /></label>
    <label>服务地址<input value={endpointUrl} onChange={e => setEndpointUrl(e.target.value)} placeholder="https://dav.jianguoyun.com/dav/" /></label>
    <label>用户名<input value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" /></label>
    <label>应用密码<input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder={initial ? '留空保留已有密码' : '应用密码（可选）'} autoComplete="new-password" /></label>
    <label className="full">书籍根目录<input value={rootPath} onChange={e => setRootPath(e.target.value)} placeholder="例如：books 或留空为服务根目录" /></label>
    {error ? <div className="pr-error full" role="alert" style={{ margin: 0 }}>{error}</div> : null}
    <div className="actions full"><button className="pr-button" onClick={onCancel} disabled={busy}>取消</button><button className="pr-button primary" onClick={() => void submit()} disabled={busy || !endpointUrl.trim() || !name.trim()}>{busy ? '保存中…' : '保存'}</button></div>
  </div>;
}

function Browser({ source, onClose }: { source: DavSource; onClose: () => void }) {
  const root = normPath(source.rootPath);
  const [path, setPath] = useState(root);
  const [entries, setEntries] = useState<DavEntry[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const seqRef = useRef(0);
  useEffect(() => {
    let cancelled = false;
    const seq = ++seqRef.current;
    useDavStore.getState().browse(source.id, source.rootPath)
      .then(list => { if (!cancelled && seq === seqRef.current) setEntries(list); })
      .catch(e => { if (!cancelled && seq === seqRef.current) { setError(String(e)); setEntries([]); } })
      .finally(() => { if (!cancelled && seq === seqRef.current) setLoading(false); });
    return () => { cancelled = true; };
  }, [source.id, source.rootPath]);
  async function load(p: string) {
    const seq = ++seqRef.current;
    setLoading(true); setError(null);
    try { const list = await useDavStore.getState().browse(source.id, p); if (seq === seqRef.current) setEntries(list); }
    catch (e) { if (seq === seqRef.current) { setError(String(e)); setEntries([]); } }
    finally { if (seq === seqRef.current) setLoading(false); }
  }
  const go = (p: string) => { setPath(normPath(p)); void load(p); };
  async function download(entry: DavEntry, isDirectory: boolean) {
    setBusyPath(entry.path); setError(null);
    try { await useDavStore.getState().startDownload(source.id, entry.path, isDirectory); }
    catch (e) { setError(String(e)); }
    finally { setBusyPath(null); }
  }
  const canGoUp = normPath(path) !== root;
  return <div>
    <div className="pr-toolbar" style={{ justifyContent: 'space-between' }}>
      <div className="pr-toolbar"><button className="pr-button" onClick={onClose}>← 返回书源</button><strong style={{ fontSize: 13.5 }}>{source.name}</strong></div>
      <button className="pr-button" onClick={() => go(source.rootPath)}>根目录</button>
    </div>
    <div className="dav-breadcrumb">
      <button className="pr-button" disabled={!canGoUp} onClick={() => go(parentPath(path))}>上一级</button>
      <span className="sep">·</span><span>{path || '（服务根目录）'}</span>
    </div>
    {error ? <div className="pr-error" role="alert" style={{ margin: '8px 0' }}>{error}</div> : null}
    {loading ? <p className="pr-muted" style={{ fontSize: 13 }}>正在读取目录…</p>
      : entries && entries.length ? <div>{entries.map(entry => <div className="dav-entry" key={entry.path}>
        <span className="kind">{entry.isDirectory ? '目录' : '文件'}</span>
        <span className="name" title={entry.name}>{entry.name}</span>
        {entry.isDirectory ? null : <span className="size">{entry.byteSize != null ? formatBytes(entry.byteSize) : ''}</span>}
        <span className="pr-toolbar">
          {entry.isDirectory
            ? <><button className="pr-button" onClick={() => go(entry.path)}>打开</button><button className="pr-button" disabled={busyPath === entry.path} onClick={() => void download(entry, true)}>作为漫画下载</button></>
            : isDownloadableFile(entry.name)
              ? <button className="pr-button primary" disabled={busyPath === entry.path} onClick={() => void download(entry, false)}>{busyPath === entry.path ? '加入中…' : '下载'}</button>
              : <span className="pr-muted" style={{ fontSize: 11.5 }}>不支持</span>}
        </span>
      </div>)}</div>
      : <p className="pr-muted" style={{ fontSize: 13 }}>空目录。</p>}
  </div>;
}

function SyncTargetForm({ sources, target }: { sources: DavSource[]; target: SyncTarget | null }) {
  const [sourceId, setSourceId] = useState(target?.sourceId ?? '');
  const [rootPath, setRootPath] = useState(target?.rootPath ?? '');
  async function apply() {
    if (!sourceId) return;
    await useDavStore.getState().setSyncTarget({ sourceId, rootPath });
  }
  return <div className="sync-set">
    <label>同步书源
      <select value={sourceId} onChange={e => { setSourceId(e.target.value); const s = sources.find(x => x.id === e.target.value); if (s) setRootPath(s.rootPath); }}>
        <option value="">选择书源</option>
        {sources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </label>
    <label>同步目录<input value={rootPath} onChange={e => setRootPath(e.target.value)} placeholder="可写目录" /></label>
    <button className="pr-button primary" disabled={!sourceId} onClick={() => run(apply())}>设为同步目录</button>
  </div>;
}

function SyncSection() {
  const { sync, sources } = useDavStore();
  const target = sync?.target ?? null;
  const targetName = target ? sources.find(s => s.id === target.sourceId)?.name ?? target.sourceId : null;
  async function clear() { await useDavStore.getState().setSyncTarget(null); }
  return <section className="sources-section">
    <h2>阅读记录同步</h2>
    <div className="sync-status">
      <span className="state">{sync ? SYNC_LABEL[sync.state] : '…'}</span>
      {target ? <span className="muted">目标：{targetName} · {target.rootPath || '服务根目录'}</span> : <span className="muted">尚未设置同步目录</span>}
      {sync?.pendingCount ? <span className="muted">待同步 {sync.pendingCount} 项</span> : null}
      {sync?.lastSuccessAt ? <span className="muted">最近成功 {new Date(sync.lastSuccessAt).toLocaleString()}</span> : null}
    </div>
    {sync?.state === 'error' && sync.error ? <div className="pr-error" role="alert" style={{ margin: '8px 0' }}>{sync.error}</div> : null}
    <div className="sync-set">
      <SyncTargetForm key={target ? `${target.sourceId}:${target.rootPath}` : 'none'} sources={sources} target={target} />
      <button className="pr-button" disabled={!target} onClick={() => run(clear())}>取消同步</button>
      <button className="pr-button" disabled={!target || sync?.state === 'syncing'} onClick={() => run(useDavStore.getState().syncNow())}>立即同步</button>
    </div>
  </section>;
}

function CacheStatus({ bookId }: { bookId: string }) {
  const [cache, setCache] = useState<BookCache | null>(null);
  useEffect(() => {
    let cancelled = false;
    desktop.getBookCache(bookId).then(c => { if (!cancelled) setCache(c); }).catch(() => {});
    return () => { cancelled = true; };
  }, [bookId]);
  async function clear() {
    await useDavStore.getState().clearCache(bookId);
    setCache(await desktop.getBookCache(bookId)); // 清理后回读
  }
  if (!cache) return null;
  return cache.cached
    ? <button className="pr-button" onClick={() => run(clear())}>清理缓存</button>
    : <span className="pr-muted" style={{ fontSize: 12 }}>未缓存</span>;
}

function LibrarySyncSection() {
  const { library } = useDavStore();
  const enabled = library?.enabled ?? false;
  async function toggle() {
    try { await useDavStore.getState().setLibraryEnabled(!enabled); }
    catch (e) { useDavStore.setState({ error: String(e) }); }
  }
  return <section className="sources-section">
    <h2>藏书同步</h2>
    <div className="sync-status">
      <label className="library-toggle">
        <input type="checkbox" checked={enabled} onChange={() => void toggle()} />
        启用藏书同步
      </label>
      {library?.syncing ? <span className="muted">同步中…</span> : null}
    </div>
    {library
      ? <div className="sync-status">
          <span className="muted">本地 {library.localCount} 本 · 云端 {library.remoteCount} 本</span>
          <span className="muted">{SCAN_LABEL[library.scanState]}</span>
          {library.pendingUploads ? <span className="muted">待传 {library.pendingUploads} 本</span> : null}
          {library.failedUploads ? <span className="muted" style={{ color: 'var(--accent)' }}>失败 {library.failedUploads} 本</span> : null}
          {library.lastSuccessAt ? <span className="muted">最近成功 {new Date(library.lastSuccessAt).toLocaleString()}</span> : null}
        </div>
      : <p className="pr-muted" style={{ fontSize: 13 }}>…</p>}
    {library?.error ? <div className="pr-error" role="alert" style={{ margin: '8px 0' }}>{library.error}</div> : null}
    {enabled ? <div className="sync-set"><button className="pr-button" disabled={library?.syncing} onClick={() => run(useDavStore.getState().syncLibrary())}>立即同步</button></div> : null}
  </section>;
}

export default function Sources() {
  const { books, busy, error: readerError } = useReaderStore();
  const localBooks=books.filter(book=>!book.cloud||book.cloud.localAvailable);
  const { sources, downloads, error: davError, ready } = useDavStore();
  const [form, setForm] = useState<{ source: SaveDavSource | null } | null>(null);
  const [browsing, setBrowsing] = useState<DavSource | null>(null);
  const error = readerError ?? davError;
  useEffect(() => { void useDavStore.getState().initialize(); }, []);
  async function add(directory: boolean) {
    try { await useReaderStore.getState().importPaths(await chooseFiles(directory)); }
    catch (e) { useReaderStore.setState({ error: String(e) }); }
  }
  async function remove(source: DavSource) {
    try { await useDavStore.getState().removeSource(source.id); }
    catch (e) { useDavStore.setState({ error: String(e) }); }
  }
  async function test(source: DavSource) {
    try { await useDavStore.getState().testSource(source.id); useDavStore.setState({ error: null }); }
    catch (e) { useDavStore.setState({ error: String(e) }); }
  }
  const edit = (source: DavSource) => setForm({ source: { id: source.id, name: source.name, endpointUrl: source.endpointUrl, username: source.username, rootPath: source.rootPath, password: null } });
  return <main style={{ background: 'var(--bg)', color: 'var(--text)', height: '100%', overflowY: 'auto' }}>
    <div style={{ padding: '20px 28px 40px' }}>
      <header className="pr-toolbar" style={{ borderBottom: '1px solid var(--border)', paddingBottom: 18, maxWidth: 860, margin: '0 auto' }}>
        <button className="pr-button" onClick={() => router.replace('/')}>← 返回书架</button><h1 style={{ fontSize: 18, margin: 0 }}>书源</h1>
      </header>
      {error ? <div className="pr-error" role="alert" style={{ maxWidth: 860, margin: '16px auto 0' }}><button aria-label="关闭错误信息" style={{ float: 'right', background: 'none', border: 0, color: 'inherit' }} onClick={() => { useReaderStore.getState().dismissError(); useDavStore.getState().dismissError(); }}>×</button>{error}</div> : null}

      <section className="sources-section">
        <h2>本地书库</h2>
        <p className="pr-muted" style={{ fontSize: 13 }}>本机可读 {localBooks.length} 本 · 电子书 {localBooks.filter(book => book.mediaType === 'ebook').length} 本 · 漫画 {localBooks.filter(book => book.mediaType === 'comic').length} 本</p>
        <div className="pr-toolbar"><button className="pr-button primary" disabled={busy} onClick={() => void add(false)}>导入文件</button><button className="pr-button" disabled={busy} onClick={() => void add(true)}>导入文件夹</button></div>
      </section>

      <section className="sources-section">
        <h2>WebDAV 书源</h2>
        {browsing ? <Browser source={browsing} onClose={() => setBrowsing(null)} />
          : form ? <SourceForm initial={form.source} onDone={() => setForm(null)} onCancel={() => setForm(null)} />
            : <>
              {sources.length ? sources.map(source => <div className="dav-source" key={source.id}>
                <div className="dav-source-main"><strong>{source.name}</strong><small>{source.endpointUrl}<span className="badge">{source.hasPassword ? '已保存凭据' : '未设凭据'}</span></small></div>
                <span className="pr-toolbar"><button className="pr-button" onClick={() => setBrowsing(source)}>浏览</button><button className="pr-button" onClick={() => void test(source)}>测试</button><button className="pr-button" onClick={() => edit(source)}>编辑</button><button className="pr-button" onClick={() => void remove(source)}>移除</button></span>
              </div>) : <p className="pr-muted" style={{ fontSize: 13 }}>尚未添加 WebDAV 书源。</p>}
              <div className="pr-toolbar" style={{ marginTop: 10 }}><button className="pr-button primary" onClick={() => setForm({ source: null })}>＋ 添加 WebDAV 书源</button></div>
            </>}
      </section>

      {ready ? <section className="sources-section">
        <h2>下载任务</h2>
        {downloads.length ? <ul className="download-list">{downloads.map(task => {
          const pct = task.totalBytes ? Math.min(100, Math.round(task.downloadedBytes / task.totalBytes * 100)) : null;
          const active = task.status === 'queued' || task.status === 'downloading' || task.status === 'indexing';
          return <li className="download-item" key={task.id}>
            <div className="download-head"><strong title={task.name}>{task.name}</strong><span className={`download-status status-${task.status}`}>{STATUS_LABEL[task.status]}</span></div>
            {active && pct !== null ? <div className="download-progress"><span style={{ width: `${pct}%` }} /></div> : null}
            <div className="download-meta">{task.totalBytes != null ? `${formatBytes(task.downloadedBytes)} / ${formatBytes(task.totalBytes)}` : (task.isDirectory ? '图片目录' : formatBytes(task.downloadedBytes))}</div>
            {task.error ? <div className="download-error">{task.error}</div> : null}
            <div className="download-actions">
              {active ? <button className="pr-button" onClick={() => run(useDavStore.getState().cancelDownload(task.id))}>取消</button> : null}
              {task.status === 'failed' || task.status === 'cancelled' ? <button className="pr-button" onClick={() => run(useDavStore.getState().retryDownload(task.id))}>重试</button> : null}
              {task.status === 'completed' && task.bookId ? <CacheStatus bookId={task.bookId} /> : null}
            </div>
          </li>;
        })}</ul> : <p className="pr-muted" style={{ fontSize: 13 }}>暂无下载任务。</p>}
      </section> : null}

      <SyncSection />
      <LibrarySyncSection />
    </div>
  </main>;
}
