# Local Windows sideload build. Requires JDK 17, Node 24, SDK 37 and NDK r27.
# No upload, no install. A new, app-specific local key is created only once.
[CmdletBinding()]
param([switch]$SignOnly, [string]$InitScript)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
Set-Location -LiteralPath $root
if (!$env:ANDROID_HOME) {
  if ($env:ANDROID_SDK_ROOT) {
    $env:ANDROID_HOME = $env:ANDROID_SDK_ROOT
  } elseif (Test-Path "$env:LOCALAPPDATA\Android\Sdk") {
    $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
  } else {
    throw 'Set ANDROID_HOME (or ANDROID_SDK_ROOT) to your Android SDK directory.'
  }
}
if (!$env:ANDROID_NDK_HOME) { $env:ANDROID_NDK_HOME = "$env:ANDROID_HOME\ndk\27.1.12297006" }
if ($env:JAVA_HOME) {
  $env:Path = "$env:JAVA_HOME\bin;$env:Path"
} elseif (!(Get-Command java -ErrorAction SilentlyContinue)) {
  throw 'Set JAVA_HOME to a JDK 17 installation or ensure java is in PATH.'
}
$node = Get-ChildItem -Path "output/validation/node24/*/node.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($node) { $env:Path = "$($node.DirectoryName);$env:Path" }
$env:NODE_ENV = 'production'
$env:EXPO_NO_TELEMETRY = '1'
$tools = "$env:ANDROID_HOME\build-tools\37.0.0"
$out = "$root\output\android\release"
New-Item -ItemType Directory -Path $out -Force | Out-Null

function Assert-LastBuildStep {
  if ($LASTEXITCODE -ne 0) { throw "Build step failed ($LASTEXITCODE)." }
}
if (!$SignOnly) {
  node tools/mobile/package-resources.mjs
  Assert-LastBuildStep
  node tools/mobile/build-rust-android.mjs
  Assert-LastBuildStep
  node node_modules/typescript/bin/tsc --noEmit
  Assert-LastBuildStep
  $options = @(':app:assembleRelease', '--max-workers=8', '--console=plain')
  if ($InitScript) {
    if (!$env:PURE_READER_CACHE) { $env:PURE_READER_CACHE = "$root\output\android\local" }
    $options += @('-I', (Resolve-Path $InitScript).Path)
  }
  & "$root\android\gradlew.bat" -p "$root\android" @options
  Assert-LastBuildStep
}

$unsigned = "$root\android\app\build\outputs\apk\release\app-release.apk"
if (!(Test-Path $unsigned)) { throw "Missing $unsigned" }
$config = (Get-Content -Raw -Encoding utf8 app.json | ConvertFrom-Json).expo
# A standalone package must support both the phone and the test emulator,
# even when the intermediate APK came from a direct Android Studio build.
$zip = [IO.Compression.ZipFile]::OpenRead($unsigned)
try {
  foreach ($entry in @('assets/index.android.bundle', 'assets/reader/index.html', 'assets/reader/engine.js',
      'assets/pdf/index.html', 'assets/pdf/vendor/pdf.mjs', 'assets/pdf/vendor/pdf.worker.mjs',
      'lib/arm64-v8a/libpure_reader_jni.so', 'lib/x86_64/libpure_reader_jni.so')) {
    if (!$zip.GetEntry($entry).Length) { throw "Incomplete APK, missing $entry" }
  }
} finally { $zip.Dispose() }
$badging = & "$tools\aapt.exe" dump badging $unsigned
Assert-LastBuildStep
$identity = "package: name='$($config.android.package)' versionCode='$($config.android.versionCode)' versionName='$($config.version)'"
if (!$badging[0].StartsWith($identity)) { throw "Check Android package and version against app.json. Found $($badging[0])" }
if ($badging -match "uses-permission: name='android.permission.(READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE|MANAGE_EXTERNAL_STORAGE|SYSTEM_ALERT_WINDOW)'") {
  throw "Unexpected storage or overlay permission."
}
$file = "$out\PureReader-Android-$($config.version)-$($config.android.versionCode).apk"
$keys = "$env:USERPROFILE\.android\pure-reader-local"
New-Item -ItemType Directory -Force -Path $keys | Out-Null
$keystore = "$keys\android-local.p12"
$pass = "$keys\password.dpapi"
if (!(Test-Path $pass)) {
  if (Test-Path $keystore) { throw "Restore the local signing password before updating." }
  $value = [Convert]::ToBase64String([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
  ConvertTo-SecureString $value -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $pass -NoNewline
}
$secret = Get-Content -Raw $pass | ConvertTo-SecureString
try {
  $env:PURE_READER_SIGN_PASSWORD = [System.Net.NetworkCredential]::new('', $secret).Password
  if (!(Test-Path $keystore)) {
    & keytool -genkeypair -storetype PKCS12 -keystore $keystore -storepass:env PURE_READER_SIGN_PASSWORD -alias purereader -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=Pure Reader Local'
    Assert-LastBuildStep
  }
  & "$tools\apksigner.bat" sign --ks $keystore --ks-key-alias purereader --ks-pass env:PURE_READER_SIGN_PASSWORD --out $file $unsigned
  Assert-LastBuildStep
} finally { Remove-Item Env:PURE_READER_SIGN_PASSWORD -ErrorAction SilentlyContinue }
& "$tools\apksigner.bat" verify --verbose --print-certs $file
Assert-LastBuildStep
& "$tools\zipalign.exe" -c -P 16 4 $file
Assert-LastBuildStep
$hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
"$hash  $([IO.Path]::GetFileName($file))" | Set-Content -Encoding ascii "$file.sha256"
Write-Output "$file ($hash)"
