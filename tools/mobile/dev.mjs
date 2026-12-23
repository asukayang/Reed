import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReaderDevServer } from './reader-dev-server.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const metroPort = 8082;

async function requireFreeMetroPort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', () => reject(new Error(`Metro 端口 ${metroPort} 已被占用；未结束任何既有进程。`)));
    probe.listen(metroPort, '0.0.0.0', () => probe.close(resolve));
  });
}

await requireFreeMetroPort();
const assets = await createReaderDevServer({ root, host: '0.0.0.0', port: 19090 });
console.log('阅读引擎开发资源已启动：');
for (const url of assets.urls) console.log(`  ${url}/__reader_dev/version`);
console.log(`Metro 使用 ${metroPort}，不占桌面 8081；用开发客户端扫描下方二维码。`);

const metro = spawn(process.execPath, [path.join(root, 'node_modules/expo/bin/cli'), 'start', '--dev-client', '--lan', '--port', String(metroPort), ...process.argv.slice(2)], {
  cwd: root, env: { ...process.env, EXPO_NO_TYPESCRIPT_SETUP: '1' }, stdio: 'inherit',
});
let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  await assets.close();
  if (metro.pid && metro.exitCode === null && metro.signalCode === null) {
    // Only the child created above and its descendants; never find processes by name or text.
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(metro.pid), '/T', '/F'], { stdio: 'ignore' });
    else metro.kill('SIGTERM');
  }
  process.exit(code);
}
process.on('SIGINT', () => { void stop(0); });
process.on('SIGTERM', () => { void stop(0); });
metro.on('error', error => { console.error(error.message); void stop(1); });
metro.on('exit', (code, signal) => { void stop(code ?? (signal ? 1 : 0)); });
