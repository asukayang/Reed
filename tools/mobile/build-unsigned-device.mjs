// Builds the unsigned device app on macOS (EAS iOS worker) and packs it into a real IPA:
//   ios/build/pure-reader-unsigned.ipa
//
//   node tools/mobile/build-unsigned-device.mjs [--scheme PureReader] [--configuration Release|Debug]
//
// Runs after the dependencies, `expo prebuild` and `pod install`. No certificate, provisioning
// profile or Apple account is used: xcodebuild is told not to sign at all, and the result is a
// device arm64 build, not a re-signed simulator app. The binary architecture itself is checked by
// whoever downloads the IPA; this script only checks the bundle.
//
// On anything but macOS on Apple silicon stops with exit code 2 before writing or running a tool.
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { arch, platform } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const buildDir = join(root, 'ios', 'build')
const bundleId = 'com.purereader.mobile'

if (platform() !== 'darwin' || arch() !== 'arm64') {
  console.error(
    `[build-unsigned-device] needs macOS on Apple silicon; this machine is ${platform()} ${arch()}. ` +
      'Nothing was built and no file was written.',
  )
  process.exit(2)
}

const schemeIndex = process.argv.indexOf('--scheme')
const scheme = schemeIndex === -1 ? 'PureReader' : process.argv[schemeIndex + 1]
const configurationIndex = process.argv.indexOf('--configuration')
const configuration = configurationIndex === -1 ? 'Release' : process.argv[configurationIndex + 1]
if (configuration !== 'Release' && configuration !== 'Debug') fail('configuration must be Release or Debug')
const development = configuration === 'Debug'
const derivedData = join(buildDir, development ? 'device-development' : 'device-unsigned')
const outputName = development ? 'pure-reader-development-unsigned' : 'pure-reader-unsigned'
const outputIpa = join(buildDir, `${outputName}.ipa`)
const app = join(derivedData, 'Build', 'Products', `${configuration}-iphoneos`, `${scheme}.app`)

run('xcodebuild', [
  '-quiet',
  '-workspace', join(root, 'ios', 'PureReader.xcworkspace'),
  '-scheme', scheme,
  '-configuration', configuration,
  '-sdk', 'iphoneos',
  '-destination', 'generic/platform=iOS',
  '-derivedDataPath', derivedData,
  'CODE_SIGNING_ALLOWED=NO',
  'CODE_SIGNING_REQUIRED=NO',
  'CODE_SIGN_IDENTITY=',
  'DEVELOPMENT_TEAM=',
], 'build the device app')

if (!existsSync(app)) fail(`xcodebuild reported success but ${app} is missing`)
const info = readPlist(join(app, 'Info.plist'))
if (JSON.stringify(info.CFBundleSupportedPlatforms) !== '["iPhoneOS"]') {
  fail(`${app} is built for ${JSON.stringify(info.CFBundleSupportedPlatforms)}, expected ["iPhoneOS"]`)
}
if (info.CFBundleIdentifier !== bundleId) {
  fail(`${app} has bundle identifier ${JSON.stringify(info.CFBundleIdentifier)}, expected ${bundleId}`)
}
// A development client loads JavaScript from Metro; only the independent Release must embed it.
for (const name of development ? ['PureReaderNativeResources.bundle'] : ['main.jsbundle', 'PureReaderNativeResources.bundle']) {
  if (!existsSync(join(app, name))) fail(`Missing ${name} in ${app}`)
}
if (existsSync(join(app, 'embedded.mobileprovision'))) fail(`${app} contains an embedded.mobileprovision; this build must be unsigned`)

if (development) {
  const plist = join(app, 'Info.plist')
  // Only the unsigned Debug app needs plain HTTP to the Windows Metro/asset servers.
  // Replace this dictionary rather than retaining NSAllowsLocalNetworking, which changes how
  // modern iOS interprets NSAllowsArbitraryLoads. The independent Release is left untouched.
  run('plutil', ['-replace', 'NSAppTransportSecurity', '-json', '{"NSAllowsArbitraryLoads":true}', plist], 'allow Debug development-server traffic')
  if (!info.NSLocalNetworkUsageDescription) {
    run('plutil', ['-insert', 'NSLocalNetworkUsageDescription', '-string', '连接电脑上的开发服务器以调试应用。', plist], 'describe Debug local-network access')
  }
  const configured = readPlist(plist)
  if (configured.NSAppTransportSecurity?.NSAllowsArbitraryLoads !== true || configured.NSAppTransportSecurity?.NSAllowsLocalNetworking !== undefined) {
    fail('Debug development-server network configuration was not applied')
  }
}

const staging = mkdtempSync(join(tmpdir(), 'pure-reader-ipa-'))
try {
  const payload = join(staging, 'Payload')
  mkdirSync(payload)
  // ditto keeps the bundle's metadata; cp does not.
  run('ditto', [app, join(payload, `${scheme}.app`)], 'copy the app into Payload')
  const partialIpa = join(buildDir, `${outputName}.tmp.ipa`)
  rmSync(partialIpa, { force: true })
  run('ditto', ['-c', '-k', '--keepParent', payload, partialIpa], 'zip Payload into the IPA')
  // rename replaces an older IPA in one step.
  renameSync(partialIpa, outputIpa)
} finally {
  rmSync(staging, { recursive: true, force: true })
}

console.log(JSON.stringify({
  ipa: outputIpa,
  bytes: statSync(outputIpa).size,
  bundleId,
  platform: 'iPhoneOS',
  scheme,
  configuration,
  requiresMetro: development,
  embeddedJavaScript: existsSync(join(app, 'main.jsbundle')),
  signed: false,
}))

function readPlist(file) {
  const result = spawnSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  if (result.error) fail(`Cannot start plutil for ${file}: ${result.error.message}`)
  if (result.status !== 0) fail(`Cannot read ${file}: plutil exited with ${result.status}`)
  try {
    return JSON.parse(result.stdout)
  } catch (error) {
    fail(`plutil did not return JSON for ${file}: ${error.message}`)
  }
}

function run(command, args, what) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.error) fail(`Cannot start ${command} to ${what}: ${result.error.message}`)
  if (result.status !== 0) fail(`Failed to ${what}: ${command} exited with ${result.status}`)
}

function fail(message) {
  console.error(`[build-unsigned-device] ${message}`)
  process.exit(1)
}
