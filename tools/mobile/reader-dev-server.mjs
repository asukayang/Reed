import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createReadStream, watch } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// iPhone Debug 构建从本机加载 reader/pdf 资源；Release 不走这里。
const MOUNTS = { reader: 'public/reader', pdf: 'public/pdf' };
const MIME = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8', js: 'text/javascript; charset=utf-8', map: 'application/json; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', md: 'text/markdown; charset=utf-8', txt: 'text/plain; charset=utf-8',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
  wasm: 'application/wasm', m4a: 'audio/mp4', mp3: 'audio/mpeg', mp4: 'video/mp4', webm: 'video/webm'
};
const DEBOUNCE_MS = 200;

function bad() {
  const e = new Error('bad path');
  e.code = 'EBADPATH';
  return e;
}

// 把 URL 路径解析成 public 源目录内的真实文件；越界一律抛错。
async function resolveFile(root, url) {
  let pathname;
  try {
    // 先看原始路径：带 .. 的请求不服务，不让 URL 规范化把它改写成别的资源
    for (const seg of url.split('?')[0].split('/')) if (seg === '..' || seg === '%2e%2e' || seg === '%2E%2E') throw bad();
    pathname = decodeURIComponent(new URL(url, 'http://x').pathname);
  } catch { throw bad(); }
  const match = /^\/(reader|pdf)(\/.*)?$/.exec(pathname);
  if (!match) throw bad();
  const [, mount, rest = '/'] = match;
  const base = await realpath(path.resolve(root, MOUNTS[mount]));
  if (pathname.includes('\\') || pathname.includes('\0')) throw bad();
  const target = path.resolve(base, `.${rest}`);
  const within = p => {
    const rel = path.relative(base, p);
    return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
  };
  if (!within(target)) throw bad();
  let info;
  try { info = await stat(target); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') { e.status = 404; }
    throw e;
  }
  // 链接指向目录外时同样不服务
  if (!within(await realpath(target))) throw bad();
  return { info, target, base, mount };
}

function sendError(res, method, status) {
  const body = status === 404 ? 'not found' : status === 405 ? 'method not allowed' : 'forbidden';
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body), ...(status === 405 ? { Allow: 'GET, HEAD' } : {}) });
  res.end(method === 'HEAD' ? undefined : body);
}

function lanAddresses() {
  return Object.values(networkInterfaces()).flat().filter(i => i?.family === 'IPv4' && !i.internal).map(i => i.address);
}

export async function createReaderDevServer({ root, host = '0.0.0.0', port = 19090 } = {}) {
  if (!root) throw new TypeError('createReaderDevServer 需要 root（项目根目录）');
  root = path.resolve(root);
  const bootId = randomUUID();
  let changes = 0;
  const revision = () => `${bootId}.${changes}`;

  const server = createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, req.method, 405);
    res.on('error', () => {});
    try {
      if (new URL(req.url, 'http://reader-dev').pathname === '/__reader_dev/version') {
        const body = JSON.stringify({ revision: revision(), project: 'pure-reader' });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
        return res.end(req.method === 'HEAD' ? undefined : body);
      }
      let file;
      try { file = await resolveFile(root, req.url); } catch (e) {
        return sendError(res, req.method, e.status ?? 403);
      }
      let target = file.target;
      if (file.info.isDirectory()) {
        if (!req.url.split('?')[0].endsWith('/')) {
          res.writeHead(301, { Location: req.url.split('?')[0] + '/' + (req.url.includes('?') ? '?' + req.url.split('?').slice(1).join('?') : ''), 'Cache-Control': 'no-store' });
          return res.end();
        }
        target = path.join(target, 'index.html');
        try { await stat(target); } catch (e) { return sendError(res, req.method, 404); }
      }
      const info = await stat(target);
      if (!info.isFile()) return sendError(res, req.method, 404);
      const relative = path.relative(file.base, await realpath(target));
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return sendError(res, req.method, 403);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(target).slice(1).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': 'no-store', 'Content-Length': info.size
      });
      if (req.method === 'HEAD') return res.end();
      const stream = createReadStream(target);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    } catch (e) {
      sendError(res, req.method, e.status ?? 404);
    }
  });
  server.keepAliveTimeout = 5000;

  const watchers = [];
  for (const dir of Object.values(MOUNTS)) {
    try {
      const w = watch(path.join(root, dir), { recursive: true }, schedule);
      w.on('error', e => console.error(`reader-dev watcher: ${e.message}`));
      watchers.push(w);
    } catch (e) {
      if (e.code !== 'ENOENT') {
        for (const watcher of watchers) watcher.close();
        throw e;
      }
    }
  }
  let timer;
  function schedule() {
    clearTimeout(timer);
    // 等写入停下再推进，避免半写文件被当成新版本
    timer = setTimeout(() => { changes++; }, DEBOUNCE_MS);
  }

  await new Promise((ok, fail) => {
    server.once('error', e => {
      if (e.code === 'EADDRINUSE') {
        const err = new Error(`端口 ${port} 已被占用，reader-dev-server 未启动（没有结束任何进程）。用 --port 或 READER_DEV_PORT 换端口。`, { cause: e });
        err.code = 'EADDRINUSE';
        fail(err);
      } else fail(e);
    });
    server.listen(port, host, () => ok());
  }).catch(error => {
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
    throw error;
  });
  const address = server.address();
  const actualPort = address.port;
  const urls = [host, ...lanAddresses()].filter((v, i, a) => a.indexOf(v) === i).map(h => `http://${h.includes(':') ? `[${h}]` : h}:${actualPort}`);

  async function close() {
    clearTimeout(timer);
    for (const w of watchers) w.close();
    const done = new Promise(ok => server.close(ok));
    server.closeAllConnections();
    await done;
  }
  return { host, port: actualPort, urls, url: urls[0], revision, close };
}

function parseArgs(argv) {
  const out = { host: process.env.READER_DEV_HOST, port: process.env.READER_DEV_PORT };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--host' || a === '--port') out[a.slice(2)] = argv[++i];
    else if (a.startsWith('--host=')) out.host = a.slice(7);
    else if (a.startsWith('--port=')) out.port = a.slice(7);
    else throw new Error(`未知参数：${a}`);
  }
  const port = Number(out.port ?? 19090);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`端口无效：${out.port}`);
  return { host: out.host ?? '0.0.0.0', port };
}

async function main() {
  const { host, port } = parseArgs(process.argv.slice(2));
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const server = await createReaderDevServer({ root, host, port });
  console.log(`reader-dev-server 已启动（Debug 资源代理）`);
  for (const u of server.urls) console.log(`  ${u}/reader/    ${u}/pdf/`);
  console.log(`  revision 接口：${server.url}/__reader_dev/version   Ctrl+C 停止`);
  let closing = false;
  const stop = signal => {
    if (closing) return;
    closing = true;
    console.log(`\n收到 ${signal}，关闭 reader-dev-server`);
    server.close().then(() => process.exit(0), () => process.exit(1));
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(e => {
    console.error(e.code === 'EADDRINUSE' ? e.message : e.stack ?? e);
    process.exit(1);
  });
}
