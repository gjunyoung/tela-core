[CmdletBinding()]
param(
    [string]$Flutter = 'flutter',
    [switch]$SkipFlutterBuild,
    [switch]$SkipZip
)

$ErrorActionPreference = 'Stop'
$uiRoot = Split-Path -Parent $PSScriptRoot
$coreRoot = Split-Path -Parent $uiRoot
$dist = Join-Path $coreRoot 'dist'
$sidecar = Join-Path $dist 'tela-core.exe'

if (-not (Test-Path -LiteralPath $sidecar)) {
    $npm = Get-Command 'npm.cmd' -ErrorAction SilentlyContinue
    if (-not $npm) {
        throw 'tela-core.exe is missing and npm.cmd was not found. Build the sidecar from the Core checkout first.'
    }
    Push-Location $coreRoot
    try {
        & $npm.Source run build:sidecar
        if ($LASTEXITCODE -ne 0) {
            throw "Sidecar build failed with exit code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }
}
if (-not (Test-Path -LiteralPath $sidecar)) {
    throw "Sidecar not found: $sidecar"
}

if (-not $SkipFlutterBuild) {
    Push-Location $uiRoot
    try {
        & $Flutter build windows --release
        if ($LASTEXITCODE -ne 0) {
            throw "flutter build windows --release failed with exit code $LASTEXITCODE. Install Visual Studio Build Tools with Desktop development with C++ first."
        }
    } finally {
        Pop-Location
    }
}

$release = Join-Path $uiRoot 'build\windows\x64\runner\Release'
$buildExe = Join-Path $release 'TelaCore.exe'
$appExe = Join-Path $release 'Tela Core.exe'
if (Test-Path -LiteralPath $buildExe) {
    if (Test-Path -LiteralPath $appExe) {
        Remove-Item -LiteralPath $appExe -Force
    }
    Rename-Item -LiteralPath $buildExe -NewName 'Tela Core.exe'
}
if (-not (Test-Path -LiteralPath $appExe)) {
    throw "Flutter release executable not found: $buildExe or $appExe"
}

$legacyExe = Join-Path $release 'tela_core_ui.exe'
if (Test-Path -LiteralPath $legacyExe) {
    Remove-Item -LiteralPath $legacyExe -Force
}

$coreDir = Join-Path $release 'core'
New-Item -ItemType Directory -Force -Path $coreDir | Out-Null
Copy-Item -LiteralPath $sidecar -Destination (Join-Path $coreDir 'tela-core.exe') -Force
Copy-Item -LiteralPath (Join-Path $coreRoot 'README.md') -Destination (Join-Path $release 'README.md') -Force

$docsDir = Join-Path $release 'docs'
if (Test-Path -LiteralPath $docsDir) {
    Remove-Item -LiteralPath $docsDir -Recurse -Force
}
Copy-Item -LiteralPath (Join-Path $coreRoot 'docs') -Destination $docsDir -Recurse -Force

Copy-Item -LiteralPath (Join-Path $uiRoot 'LICENSE') -Destination (Join-Path $release 'LICENSE') -Force
Copy-Item -LiteralPath (Join-Path $uiRoot 'THIRD_PARTY_NOTICES.md') -Destination (Join-Path $release 'THIRD_PARTY_NOTICES.md') -Force
$thirdPartyDir = Join-Path $release 'third_party'
if (Test-Path -LiteralPath $thirdPartyDir) {
    Remove-Item -LiteralPath $thirdPartyDir -Recurse -Force
}
Copy-Item -LiteralPath (Join-Path $uiRoot 'third_party') -Destination $thirdPartyDir -Recurse -Force

$zip = $null
if (-not $SkipZip) {
    $zip = Join-Path $dist 'TelaCore-win64.zip'
    if (Test-Path -LiteralPath $zip) {
        Remove-Item -LiteralPath $zip -Force
    }
    Compress-Archive -Path (Join-Path $release '*') -DestinationPath $zip -Force
}

Write-Output "Release directory: $release"
if ($zip) {
    Write-Output "Portable archive: $zip"
}
