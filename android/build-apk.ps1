#Requires -Version 5.1
<#
  构建「我的时钟」Android APK（无需 Gradle / Android Studio）。

  依赖：
    - JDK 8+（javac / keytool / java）
    - Android SDK build-tools（aapt2、d8、zipalign、apksigner）
    - Android SDK platform（android.jar）
  这些工具可以来自完整的 Android SDK，也可以用命令行工具下载后解压到 .android-sdk。

  用法：
    powershell -ExecutionPolicy Bypass -File android\build-apk.ps1
    powershell -ExecutionPolicy Bypass -File android\build-apk.ps1 -SdkDir D:\Android\Sdk
#>
[CmdletBinding()]
param(
    [string]$SdkDir = "",
    [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not $OutDir) { $OutDir = Join-Path $PSScriptRoot "dist" }

function Write-Step([string]$Text) {
    Write-Host ""
    Write-Host "==> $Text" -ForegroundColor Cyan
}

function Find-FirstDirectory([string[]]$Roots, [string]$Marker) {
    foreach ($base in $Roots) {
        if (-not $base -or -not (Test-Path $base)) { continue }
        if (Test-Path (Join-Path $base $Marker)) { return $base }
        $found = Get-ChildItem $base -Directory -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending |
            Where-Object { Test-Path (Join-Path $_.FullName $Marker) } |
            Select-Object -First 1
        if ($found) { return $found.FullName }
    }
    return $null
}

# ---------- 1. 定位 SDK ----------
Write-Step "定位 Android SDK"
if (-not $SdkDir) {
    $candidates = @(
        (Join-Path $root ".android-sdk"),
        (Join-Path $root ".tmp\sdk"),
        $env:ANDROID_HOME,
        $env:ANDROID_SDK_ROOT,
        (Join-Path $env:LOCALAPPDATA "Android\Sdk")
    )
    $SdkDir = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}
if (-not $SdkDir -or -not (Test-Path $SdkDir)) {
    throw "找不到 Android SDK。请用 -SdkDir 指定，或把 SDK 解压到 $root\.android-sdk。"
}
$buildTools = Find-FirstDirectory @((Join-Path $SdkDir "build-tools")) "aapt2.exe"
if (-not $buildTools) { throw "在 $SdkDir 下找不到 build-tools（需要 aapt2.exe）。" }
$platform = Find-FirstDirectory @((Join-Path $SdkDir "platforms"), (Join-Path $SdkDir "platform")) "android.jar"
if (-not $platform) { throw "在 $SdkDir 下找不到 platform（需要 android.jar）。" }
$androidJar = Join-Path $platform "android.jar"
$aapt2 = Join-Path $buildTools "aapt2.exe"
$d8 = Join-Path $buildTools "d8.bat"
$zipalign = Join-Path $buildTools "zipalign.exe"
$apksigner = Join-Path $buildTools "apksigner.bat"

Write-Host "    build-tools : $buildTools"
Write-Host "    platform    : $platform"

$javac = if ($env:JAVA_HOME -and (Test-Path (Join-Path $env:JAVA_HOME "bin\javac.exe"))) {
    Join-Path $env:JAVA_HOME "bin\javac.exe"
} else { "javac" }
$keytool = if ($env:JAVA_HOME -and (Test-Path (Join-Path $env:JAVA_HOME "bin\keytool.exe"))) {
    Join-Path $env:JAVA_HOME "bin\keytool.exe"
} else { "keytool" }
if (-not (Get-Command java -ErrorAction SilentlyContinue)) {
    throw "找不到 java。请安装 JDK 8+ 并设置 JAVA_HOME。"
}

# ---------- 2. 准备构建目录 ----------
$build = Join-Path $PSScriptRoot "build"
if (Test-Path $build) { Remove-Item $build -Recurse -Force }
$assets = Join-Path $build "assets"
$classes = Join-Path $build "classes"
$dex = Join-Path $build "dex"
$compiled = Join-Path $build "compiled"
New-Item -ItemType Directory -Force $assets, $classes, $dex, $compiled | Out-Null
New-Item -ItemType Directory -Force $OutDir | Out-Null

Write-Step "复制 Web 资源"
Copy-Item (Join-Path $PSScriptRoot "web\*") $assets -Recurse
Write-Host "    assets -> $assets"

# ---------- 3. 资源 -> R.java + 基础 APK ----------
Write-Step "aapt2 编译资源"
$baseApk = Join-Path $build "base.apk"
$rjava = Join-Path $build "rjava"
New-Item -ItemType Directory -Force $rjava | Out-Null
& $aapt2 compile --dir (Join-Path $PSScriptRoot "wrapper\res") -o $compiled
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile 失败。" }

Write-Step "aapt2 链接 APK（含 assets / 生成 R.java）"
$flats = Get-ChildItem $compiled -Recurse -Filter *.flat | ForEach-Object { $_.FullName }
$linkArgs = @(
    "link", "-o", $baseApk,
    "-I", $androidJar,
    "--manifest", (Join-Path $PSScriptRoot "wrapper\AndroidManifest.xml"),
    "-A", $assets,
    "--java", $rjava,
    "--min-sdk-version", "24",
    "--target-sdk-version", "34",
    "--version-code", "14",
    "--version-name", "1.3.1",
    "--auto-add-overlay"
) + $flats
& $aapt2 @linkArgs
if ($LASTEXITCODE -ne 0) { throw "aapt2 link 失败。" }

# ---------- 4. 编译 Java ----------
Write-Step "编译 Java（minSdk 24）"
$sources = @(
    Get-ChildItem (Join-Path $PSScriptRoot "wrapper\src") -Recurse -Filter *.java |
        ForEach-Object { $_.FullName }
) + @(
    Get-ChildItem $rjava -Recurse -Filter *.java | ForEach-Object { $_.FullName }
)
if (-not $sources) { throw "wrapper/src 下没有 Java 源码。" }
& $javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options -bootclasspath $androidJar -d $classes $sources
if ($LASTEXITCODE -ne 0) { throw "javac 失败。" }

Write-Step "d8 生成 classes.dex"
$classFiles = Get-ChildItem $classes -Recurse -Filter *.class | ForEach-Object { $_.FullName }
& $d8 --release --lib $androidJar --min-api 24 --output $dex $classFiles
if ($LASTEXITCODE -ne 0) { throw "d8 失败。" }

Write-Step "加入 classes.dex"
$zipScript = @"
import zipfile
apk = r'''$baseApk'''
dex = r'''$(Join-Path $dex "classes.dex")'''
with zipfile.ZipFile(apk, 'a') as z:
    z.write(dex, 'classes.dex')
print('    classes.dex added')
"@
python -c $zipScript
if ($LASTEXITCODE -ne 0) { throw "写入 classes.dex 失败。" }

# ---------- 5. 对齐 + 签名 ----------
Write-Step "zipalign + apksigner"
# 固定放在 android/keystore 里：重复构建使用同一把调试密钥，APK 可以直接覆盖安装
$keystoreDir = Join-Path $PSScriptRoot "keystore"
New-Item -ItemType Directory -Force $keystoreDir | Out-Null
$keystore = Join-Path $keystoreDir "debug.keystore"
if (-not (Test-Path $keystore)) {
    & $keytool -genkeypair -v -keystore $keystore -storepass android -keypass android `
        -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 `
        -dname "CN=Android Debug,O=Android,C=US" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "生成 debug keystore 失败。" }
}
$aligned = Join-Path $build "aligned.apk"
& $zipalign -f -p 4 $baseApk $aligned | Out-Null
if ($LASTEXITCODE -ne 0) { throw "zipalign 失败。" }

$apkName = "MyClock-1.3.1.apk"
$finalApk = Join-Path $OutDir $apkName
& $apksigner sign --ks $keystore --ks-pass pass:android --key-pass pass:android --out $finalApk $aligned
if ($LASTEXITCODE -ne 0) { throw "apksigner 签名失败。" }
& $apksigner verify $finalApk
if ($LASTEXITCODE -ne 0) { throw "APK 签名校验失败。" }

& $zipalign -c -v 4 $finalApk | Select-Object -Last 1
& $aapt2 dump badging $finalApk | Select-Object -First 3

$size = [math]::Round((Get-Item $finalApk).Length / 1KB, 1)
Write-Host ""
Write-Host "构建完成：$finalApk ($size KB)" -ForegroundColor Green
Write-Host "安装：adb install -r `"$finalApk`"（或把 APK 传到手机点击安装）"
exit 0
