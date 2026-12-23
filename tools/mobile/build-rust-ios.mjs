// Builds the reader core (Rust) for iOS on macOS and puts it where the PureReaderNative podspec
// links it:
//   modules/pure-reader-native/ios/vendor/PureReaderNativeCore.xcframework
//       ios-arm64/         device      (aarch64-apple-ios)
//       ios-arm64_x86_64-simulator/   (aarch64-apple-ios-sim + x86_64-apple-ios)
//   modules/pure-reader-native/ios/include/pure_reader.h   (public header of the pod, read by its Swift files)
//
//   node tools/mobile/build-rust-ios.mjs                 device + simulator slices
//   node tools/mobile/build-rust-ios.mjs --device-only   device slice only
//
// On EAS this is the `eas-build-pre-install` package script: it must run before `pod install`,
// which is when the podspec looks for the XCFramework.
//
// Device and simulator arm64 cannot be merged with lipo (same CPU, different platform). Only
// the two simulator CPUs are merged; device remains a separate XCFramework slice. On Windows/Linux
// stops with exit code 2 and writes nothing, so no stub or old binary stands in for a build.
import { existsSync, mkdirSync, mkdtempSync, copyFileSync, renameSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { platform, arch, homedir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const crateDir = join(root, 'crates', 'pure-reader-core')
const crateManifest = join(crateDir, 'Cargo.toml')
const nativeDir = join(root, 'modules', 'pure-reader-native', 'ios')
const outputFramework = join(nativeDir, 'vendor', 'PureReaderNativeCore.xcframework')
const outputHeader = join(nativeDir, 'include', 'pure_reader.h')
const deviceOnly = process.argv.includes('--device-only')
const slices = [
  { target: 'aarch64-apple-ios' },
].concat(deviceOnly ? [] : [{ target: 'aarch64-apple-ios-sim' }, { target: 'x86_64-apple-ios' }])

if (platform() !== 'darwin' || arch() !== 'arm64') {
  if (process.env.EAS_BUILD_PLATFORM === 'android') {
    console.log('[build-rust-ios] not an iOS build; skipped, nothing written')
    process.exit(0)
  }
  console.error(
    `[build-rust-ios] iOS needs macOS on Apple silicon; this machine is ${platform()} ${arch()}. ` +
      'The reader core was NOT built and no substitute file was written.',
  )
  process.exit(2)
}
if (!existsSync(crateManifest)) fail(`Missing ${crateManifest}`)
if (process.env.CARGO_TARGET_DIR) {
  fail('CARGO_TARGET_DIR is not supported here: the build reads the library from crates/pure-reader-core/target')
}

// Artifacts stay inside the crate so an EAS cache of crates/pure-reader-core/target restores them.
const env = { ...process.env }
delete env.CARGO_TARGET_DIR
const targetDir = join(crateDir, 'target')
const cargoHome = process.env.CARGO_HOME || join(homedir(), '.cargo')
if (!process.env.CARGO_HOME && !existsSync(join(cargoHome, 'bin', 'cargo')) && process.env.EAS_BUILD) {
  // EAS images do not ship Rust. Minimal profile, into the build user's home.
  run('/bin/bash', ['-c', 'curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal'], 'install the Rust toolchain')
}
const cargo = tool('cargo', cargoHome)
const rustup = tool('rustup', cargoHome)
run(rustup, ['target', 'add', ...slices.map(slice => slice.target)], 'install Rust iOS targets')

// Only the library name is needed from Cargo.toml; a full TOML parser is not worth a dependency.
const manifest = readFileSync(crateManifest, 'utf8')
const section = name => {
  const lines = []
  let inside = false
  for (const line of manifest.split(/\r?\n/)) {
    const header = line.match(/^\s*\[([^\]]+)\]/)
    if (header) inside = header[1] === name
    else if (inside) lines.push(line)
  }
  return lines.join('\n')
}
const value = (body, key) => body.match(new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm'))?.[1]
const libraryName = value(section('lib'), 'name') ?? value(section('package'), 'name')?.replaceAll('-', '_')
if (!libraryName) fail(`Cannot read the library name from ${crateManifest}`)
const locked = existsSync(join(crateDir, 'Cargo.lock')) ? ['--locked'] : []

const staging = mkdtempSync(join(tmpdir(), 'pure-reader-ios-'))
try {
  const headerDir = join(staging, 'headers')
  mkdirSync(headerDir, { recursive: true })
  const headerSource = join(crateDir, 'include', 'pure_reader.h')
  if (!existsSync(headerSource)) fail(`Missing ${headerSource}`)
  copyFileSync(headerSource, join(headerDir, 'pure_reader.h'))

  // CocoaPods requires the same binary name across slices; separate their staging directories.
  const libraries = []
  for (const slice of slices) {
    run(cargo, ['build', '--release', '--lib', ...locked, '--target', slice.target,
      '--manifest-path', crateManifest, '--target-dir', targetDir], `build ${slice.target}`)
    const built = join(targetDir, slice.target, 'release', `lib${libraryName}.a`)
    if (!existsSync(built)) fail(`Cargo reported success but ${built} is missing (is the crate a staticlib?)`)
    const libraryDir = join(staging, slice.target)
    mkdirSync(libraryDir, { recursive: true })
    const library = join(libraryDir, `lib${libraryName}.a`)
    copyFileSync(built, library)
    libraries.push(library)
  }

  const createArgs = ['-library', libraries[0], '-headers', headerDir]
  if (!deviceOnly) {
    const simulatorDir = join(staging, 'simulator')
    mkdirSync(simulatorDir, { recursive: true })
    const simulator = join(simulatorDir, `lib${libraryName}.a`)
    // Release simulator builds request both CPUs, even on an Apple silicon worker.
    run('xcrun', ['lipo', '-create', ...libraries.slice(1), '-output', simulator], 'merge simulator architectures')
    createArgs.push('-library', simulator, '-headers', headerDir)
  }

  mkdirSync(dirname(outputFramework), { recursive: true })
  mkdirSync(dirname(outputHeader), { recursive: true })
  // xcodebuild validates the final suffix, including for a temporary output directory.
  const framework = join(dirname(outputFramework), 'PureReaderNativeCore.tmp.xcframework')
  rmSync(framework, { recursive: true, force: true })
  // A static library per platform, each with the same headers; CocoaPods picks the slice.
  run('xcodebuild', ['-create-xcframework', ...createArgs, '-output', framework], 'create the XCFramework')
  rmSync(outputFramework, { recursive: true, force: true })
  renameSync(framework, outputFramework)

  copyFileSync(headerSource, `${outputHeader}.tmp`)
  rmSync(outputHeader, { force: true })
  renameSync(`${outputHeader}.tmp`, outputHeader)
  console.log(`[build-rust-ios] wrote ${slices.length} slice(s) to modules/pure-reader-native/ios/vendor/PureReaderNativeCore.xcframework`)
} finally {
  rmSync(staging, { recursive: true, force: true })
}

function tool(name, home) {
  const installed = join(home, 'bin', name)
  return existsSync(installed) ? installed : name
}

function run(command, args, what) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env })
  if (result.error) fail(`Cannot start ${command} for "${what}": ${result.error.message}`)
  if (result.status !== 0) fail(`"${what}" failed with exit code ${result.status} (${command} ${args.join(' ')})`)
}

function fail(message) {
  console.error(`[build-rust-ios] ${message}`)
  process.exit(1)
}
