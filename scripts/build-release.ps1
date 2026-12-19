param([string]$Tag, [string]$Notes)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$config = Get-Content -Raw -Encoding utf8 src-tauri/tauri.conf.json | ConvertFrom-Json
$version = $config.version
if ($version -notmatch '^\d+\.\d+\.\d+$' -or ($Tag -and $Tag -cne "v$version")) {
    throw "Release tag must match the stable app version v$version."
}
if ((Get-Content -Raw package.json | ConvertFrom-Json).version -ne $version) {
    throw 'package.json version does not match tauri.conf.json.'
}
if (!$env:TAURI_SIGNING_PRIVATE_KEY) {
    $key = Join-Path $env:USERPROFILE '.tauri/mona-canvas/updater.key'
    if ($env:CI -or !(Test-Path -LiteralPath $key -PathType Leaf)) {
        throw 'Set TAURI_SIGNING_PRIVATE_KEY before building a release.'
    }
    if ((Get-Content -Raw -LiteralPath "$key.pub").Trim() -cne $config.plugins.updater.pubkey) {
        throw 'Local signing key does not match the updater public key.'
    }
    $env:TAURI_SIGNING_PRIVATE_KEY = $key
}
try {
    pnpm tauri build --ci --bundles nsis --config src-tauri/tauri.release.conf.json
    if ($LASTEXITCODE -ne 0) { throw 'Tauri release build failed.' }
} finally {
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY,Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
}

# GitHub normalizes whitespace in asset names. Choose the exact URL before uploading.
$dir = 'src-tauri/target/github-release'
New-Item -Path $dir -ItemType Directory -Force | Out-Null
$name = "Mona-Canvas_${version}_x64-setup.exe"
$source = "src-tauri/target/release/bundle/nsis/Mona Canvas_${version}_x64-setup.exe"
Copy-Item -LiteralPath $source -Destination "$dir/$name" -Force
Copy-Item -LiteralPath "$source.sig" -Destination "$dir/$name.sig" -Force
$base = $config.plugins.updater.endpoints[0] -replace '/latest/download/latest\.json$', ''
if (!$Notes) { $Notes = (Get-Content -Raw -Encoding utf8 RELEASE_NOTES.md).Trim() }
$manifest = @{
    version = $version
    notes = $Notes
    pub_date = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
    platforms = @{
        'windows-x86_64' = @{
            url = "$base/download/v$version/$name"
            signature = (Get-Content -Raw -LiteralPath "$source.sig").Trim()
        }
    }
}
$manifest | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8NoBOM "$dir/latest.json"
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib commands::updater::tests::verify_release_bundle -- --ignored --exact
if ($LASTEXITCODE -ne 0) { throw 'Release verification failed.' }
Write-Host "Verified release v$version in $dir"
