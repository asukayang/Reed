import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
let node = process.execPath;
if (Number(process.versions.node.split('.')[0]) < 24) {
  const base = path.join(root,'output/validation/node24');
  const candidates = existsSync(base) ? readdirSync(base).map(name=>path.join(base,name,'node.exe')) : [];
  node = candidates.find(file=>existsSync(file)) ?? node;
  if (node === process.execPath) { console.error('构建需要 Node 24。请使用项目 .node-version 指定版本。'); process.exit(1); }
}
const env = {...process.env, PATH:path.dirname(node)+path.delimiter+process.env.PATH};
function run(args) {
  const result = spawnSync(node,args,{cwd:root,env,stdio:'inherit'});
  if(result.error) throw result.error;
  if(result.status !== 0) process.exit(result.status ?? 1);
}
const expo = path.join(root,'node_modules/expo/bin/cli');
function tauriBin() {
  const directory = path.join(root,'node_modules/@tauri-apps/cli');
  const pkg = JSON.parse(readFileSync(path.join(directory,'package.json'),'utf8'));
  return path.join(directory, typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.tauri);
}
function tauri(...args) {
  run([tauriBin(),...args]);
}
// 桌面开发热重载：Expo Metro 只在回环地址跑，Tauri dev 用 devUrl 指向 Metro，
// 自带 Rust 文件监听（改 src-tauri 源码自动重建重启）。PURE_READER_DATA_DIR 隔离，
// 不碰真实书库，也就不会有真实 WebDAV 流量。
function desktopDev(passthrough) {
  if (passthrough.some(arg=>/^(--(?:port|host|lan|tunnel)|-[pm])(?:=|$)/.test(arg))) throw new Error('桌面开发服务器固定为本机 localhost:8081');
  const devEnv = {...env, BROWSER:'none', EXPO_NO_TYPESCRIPT_SETUP:'1', PURE_READER_DATA_DIR: process.env.PURE_READER_DATA_DIR ?? path.join(root,'output','dev-data')};
  const metro = spawn(node,[expo,'start','--web','--localhost','--port','8081',...passthrough],{cwd:root,env:devEnv,stdio:'inherit'});
  const app = spawn(node,[tauriBin(),'dev','--config',path.join(root,'src-tauri','tauri.dev.conf.json')],{cwd:root,env:devEnv,stdio:'inherit'});
  const children = [metro,app];
  let finished = false;
  const finish = (code) => {
    if (finished) return;
    finished = true;
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          if (process.platform === 'win32') spawnSync('taskkill',['/pid',String(child.pid),'/T','/F'],{stdio:'ignore'});
          else child.kill('SIGTERM');
        } catch {}
      }
    }
    process.exit(code);
  };
  process.on('SIGINT',()=>finish(130));
  process.on('SIGTERM',()=>finish(143));
  for (const child of children) {
    child.on('exit',(code,signal)=>finish(code ?? (signal ? 1 : 0)));
    child.on('error',(error)=>{console.error(String(error));finish(1);});
  }
}
switch(process.argv[2]) {
  case 'web': run([expo,'start','--web',...process.argv.slice(3)]); break;
  case 'build': run([expo,'export','--platform','web']); break;
  case 'desktop': desktopDev(process.argv.slice(3)); break;
  case 'package': run([expo,'export','--platform','web']); tauri('build'); break;
  case 'check': run(['node_modules/typescript/bin/tsc','--noEmit']); run([expo,'lint']); break;
  case 'mobile': run([expo,'start','--dev-client',...process.argv.slice(3)]); break;
  case 'mobile-dev': run(['tools/mobile/dev.mjs',...process.argv.slice(3)]); break;
  case 'mobile-reader-assets': run(['tools/mobile/reader-dev-server.mjs',...process.argv.slice(3)]); break;
  case 'mobile-assets': run(['tools/mobile/package-resources.mjs',...process.argv.slice(3)]); break;
  case 'mobile-export': run([expo,'export','--platform','ios','--output-dir','output/mobile/export',...process.argv.slice(3)]); break;
  default: throw new Error('Unknown run command');
}
