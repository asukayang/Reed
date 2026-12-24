# Dot-source in a dedicated PowerShell terminal: . .\tools\harmony\env.ps1
param([string]$Studio = "$env:ProgramFiles\Huawei\DevEco Studio")
$nativeDir = "$Studio\sdk\default\openharmony\native"
$llvmDir = "$nativeDir\llvm\bin"
if (!(Test-Path "$llvmDir\clang.exe")) { throw "Missing DevEco Native SDK: $nativeDir" }
$env:DEVECO_SDK_HOME = "$Studio\sdk"
$env:OHOS_NDK_HOME = $nativeDir
$env:JAVA_HOME = "$Studio\jbr"
$env:Path = "$Studio\tools\node;$Studio\tools\ohpm\bin;$Studio\tools\hvigor\bin;$Studio\sdk\default\openharmony\toolchains;$env:JAVA_HOME\bin;$env:Path"
foreach ($arch in 'aarch64','x86_64') {
    $triple = "${arch}_unknown_linux_ohos"
    $cargoKey = 'CARGO_TARGET_' + $triple.ToUpperInvariant()
    Set-Item "Env:CC_$triple" "$llvmDir\clang.exe"
    Set-Item "Env:CXX_$triple" "$llvmDir\clang++.exe"
    Set-Item "Env:AR_$triple" "$llvmDir\llvm-ar.exe"
    $flags = "--target=$arch-linux-ohos -D__MUSL__"
    Set-Item "Env:CFLAGS_$triple" $flags
    Set-Item "Env:CXXFLAGS_$triple" $flags
    Set-Item "Env:${cargoKey}_LINKER" "$llvmDir\clang.exe"
    Set-Item "Env:${cargoKey}_RUSTFLAGS" "-C link-arg=--target=$arch-linux-ohos"
}
