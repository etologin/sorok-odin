param(
    [Parameter(Mandatory)][string]$SdkRoot,
    [Parameter(Mandatory)][string]$JavaHome,
    [Parameter(Mandatory)][string]$KeyStore
)

$ErrorActionPreference = 'Stop'
$SdkRoot = (Resolve-Path -LiteralPath $SdkRoot).Path
$JavaHome = (Resolve-Path -LiteralPath $JavaHome).Path
$KeyStore = (Resolve-Path -LiteralPath $KeyStore).Path
if (!$env:SOROK_ODIN_STOREPASS) { throw 'Set SOROK_ODIN_STOREPASS before signing.' }
$env:JAVA_HOME = $JavaHome
$tools = Join-Path $SdkRoot 'build-tools/35.0.0'
$platform = Join-Path $SdkRoot 'platforms/android-35/android.jar'
$output = Join-Path $PSScriptRoot 'build'
$build = Join-Path ([IO.Path]::GetTempPath()) ("sorok-odin-apk-" + [guid]::NewGuid().ToString('N'))
$classes = Join-Path $build 'classes'
$dex = Join-Path $build 'dex'
New-Item -ItemType Directory -Force -Path $classes, $dex, $output | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'res') -Destination $build -Recurse
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'AndroidManifest.xml') -Destination $build
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'src/io/github/etologin/sorokodin/MainActivity.java') -Destination $build

function Invoke-Tool([string]$Executable, [string[]]$Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Build failed in $([IO.Path]::GetFileName($Executable))" }
}

$resources = Join-Path $build 'resources.zip'
$unsigned = Join-Path $build 'unsigned.apk'
$aligned = Join-Path $build 'aligned.apk'
$apk = Join-Path $build 'Sorok-odin.apk'
$manifest = Join-Path $build 'AndroidManifest.xml'
$source = Join-Path $build 'MainActivity.java'
$sourcesJar = Join-Path $build 'classes.jar'
Invoke-Tool (Join-Path $tools 'aapt2.exe') @('compile', '--dir', (Join-Path $build 'res'), '-o', $resources)
Invoke-Tool (Join-Path $tools 'aapt2.exe') @('link', '-I', $platform, '--manifest', $manifest, '-o', $unsigned, $resources)
Invoke-Tool (Join-Path $JavaHome 'bin/javac.exe') @('--release', '8', '-encoding', 'UTF-8', '-cp', $platform, '-d', $classes, $source)
Invoke-Tool (Join-Path $JavaHome 'bin/jar.exe') @('cf', $sourcesJar, '-C', $classes, '.')
Invoke-Tool (Join-Path $tools 'd8.bat') @('--lib', $platform, '--min-api', '26', '--output', $dex, $sourcesJar)
Invoke-Tool (Join-Path $JavaHome 'bin/jar.exe') @('uf', $unsigned, '-C', $dex, 'classes.dex')
Invoke-Tool (Join-Path $tools 'zipalign.exe') @('-f', '4', $unsigned, $aligned)
Invoke-Tool (Join-Path $tools 'apksigner.bat') @('sign', '--ks', $KeyStore, '--ks-key-alias', 'sorok-odin', '--ks-pass', 'env:SOROK_ODIN_STOREPASS', '--out', $apk, $aligned)
Invoke-Tool (Join-Path $tools 'apksigner.bat') @('verify', '--verbose', $apk)
$deliverable = Join-Path $output 'Sorok-odin.apk'
Copy-Item -LiteralPath $apk -Destination $deliverable -Force
Write-Output $deliverable
