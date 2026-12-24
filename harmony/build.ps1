param([ValidateSet('both','x86_64','aarch64')][string]$Arch='both',[switch]$UIOnly,[switch]$DebugCore)
$ErrorActionPreference='Stop'
Push-Location "$PSScriptRoot/.."
try {
  # env.ps1 loops over $arch; PowerShell variable names are case insensitive.
  $requestedArch=$Arch
  . ./tools/harmony/env.ps1
  $Arch=$requestedArch
  if (!$UIOnly) {
    node harmony/pack.mjs
    if($LASTEXITCODE){throw 'Asset pack failed'}
    $targets=if($Arch -eq 'both'){@('x86_64','aarch64')}else{@($Arch)}
    foreach($cpu in $targets){
      $target="$cpu-unknown-linux-ohos"
      $abi=if($cpu -eq 'aarch64'){'arm64-v8a'}else{'x86_64'}
      $profile=if($DebugCore){'debug'}else{'release'}
      $argsCargo=@('build','--locked','--manifest-path','crates/pure-reader-core/Cargo.toml','--target',$target,'--target-dir','output/harmony-rust','-q')
      if(!$DebugCore){$argsCargo+='--release'}
      cargo @argsCargo
      if($LASTEXITCODE){throw 'Rust build failed'}
      New-Item -ItemType Directory -Force "harmony/entry/libs/$abi" | Out-Null
      & "$llvmDir/clang++.exe" "--target=$cpu-linux-ohos" -std=c++17 -O2 -shared -fPIC -static-libstdc++ '-Wl,--no-undefined' '-Wl,-s' -Icrates/pure-reader-core/include -Ioutput/harmony-assets harmony/native/reed.cpp output/harmony-assets/assets.S "output/harmony-rust/$target/$profile/libpure_reader_core.a" '-lace_napi.z' '-ltime_service_ndk' '-lasset_ndk.z' -o "harmony/entry/libs/$abi/libreed.so"
      if($LASTEXITCODE){throw 'Native bridge build failed'}
    }
  }
  Set-Location harmony
  if(!(Test-Path entry/oh_modules/libreed.so)){ohpm install; if($LASTEXITCODE){throw 'OHPM failed'}}
  hvigorw assembleHap --no-daemon
  if($LASTEXITCODE){throw 'HAP build failed'}
} finally { Pop-Location }
