// Compile the same Rust static library used by Swift and link a small UTF-8 JNI facade.
import { spawnSync } from 'node:child_process'
import { mkdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const core = join(root, 'crates/pure-reader-core')
const host = join(root, 'modules/pure-reader-native/android')
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
const ndk = process.env.ANDROID_NDK_HOME || join(sdk, 'ndk/27.1.12297006')
const win = process.platform === 'win32'
const bin = join(ndk, 'toolchains/llvm/prebuilt', (win ? 'windows' : process.platform) + '-x86_64', 'bin')
const tool = name => join(bin, name + (win ? '.exe' : ''))
const run = (exe, args, env = process.env) => {
  const p = spawnSync(exe, args, {cwd: core, env, stdio: 'inherit'})
  if (p.error) throw p.error
  if (p.status !== 0) process.exit(p.status ?? 1)
}
if (!existsSync(tool('clang'))) throw Error('Set ANDROID_NDK_HOME to an installed NDK')
for (const [abi, target] of [['arm64-v8a','aarch64-linux-android'], ['x86_64','x86_64-linux-android']]) {
  const key = target.replaceAll('-', '_')
  const triple = target + '26'
  const env = {
    ...process.env,
    CARGO_TARGET_DIR: join(core,'target'),
    ['CC_' + key]: tool('clang'),
    ['AR_' + key]: tool('llvm-ar'),
    ['CFLAGS_' + key]: '--target=' + triple,
    ['CARGO_TARGET_' + key.toUpperCase() + '_LINKER']: tool('clang'),
    ['CARGO_TARGET_' + key.toUpperCase() + '_RUSTFLAGS']: '-Clink-arg=--target=' + triple,
  }
  run('cargo', ['build', '--locked', '--release', '--lib', '--target', target], env)
  const out = join(host, 'generated/jniLibs', abi)
  mkdirSync(out,{recursive:true})
  run(tool('clang'), ['--target=' + triple, '-fPIC', '-O2', '-Wall', '-Werror', '-shared',
    '-I' + join(core, 'include'), join(host, 'src/main/cpp/bridge.c'),
    join(core, 'target', target, 'release/libpure_reader_core.a'),
    '-Wl,-soname,libpure_reader_jni.so,--exclude-libs,ALL,--gc-sections,-z,defs,-z,max-page-size=16384,-z,common-page-size=16384',
    '-llog', '-landroid', '-lm', '-ldl', '-s', '-o', join(out, 'libpure_reader_jni.so')])
}
