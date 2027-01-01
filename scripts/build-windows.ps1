param(
    [string]$Python = "python",
    [switch]$Zip,
    [switch]$Installer,
    [string]$Compiler,
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string]$Version
)

$ErrorActionPreference = "Stop"
$project = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $project
try {
    & cargo build --locked --release --target-dir target
    if ($LASTEXITCODE -ne 0) { throw "Could not build the Cipher Rust runtime." }
    $studioRoot = Join-Path $project 'studio'
    $studioModules = foreach ($module in (Get-ChildItem (Join-Path $studioRoot 'cipher_studio') -Recurse -File -Filter '*.py')) {
        $relativeDir = $module.DirectoryName.Substring($studioRoot.Length + 1).Replace('\', '/')
        "--add-data"
        "$($module.FullName):studio/$relativeDir"
    }
    & $Python -m PyInstaller --noconfirm --onedir --windowed --name Cipher --specpath build `
        --paths src --hidden-import tabulate --copy-metadata tabulate --collect-data plotly --collect-data scipy `
        --collect-all psycopg_binary `
        --add-data "$project/cipher-ui/index.html:cipher-ui" --add-data "$project/cipher-ui/app.js:cipher-ui" `
        --add-data "$project/cipher-ui/cipher-delimited.js:cipher-ui" --add-data "$project/cipher-ui/cipher-match.mjs:cipher-ui" `
        --add-data "$project/cipher-ui/ocean-reflection.svg:cipher-ui" --add-data "$project/cipher-ui/style.css:cipher-ui" --add-data "$project/cipher-ui/config.js:cipher-ui" `
        --add-data "$project/cipher-ui/PublicSans-Variable-latin.woff2:cipher-ui" --add-data "$project/cipher-ui/GeistMono-Variable.woff2:cipher-ui" `
        --add-data "$project/cipher-ui/cipher-logo.svg:cipher-ui" `
        --add-data "$project/data/sample_datasets:data/sample_datasets" `
        --add-data "$project/licenses:licenses" --add-data "$studioRoot/requirements.txt:studio" `
        --add-data "$studioRoot/data:studio/data" --add-data "$studioRoot/examples:studio/examples" `
        @studioModules "$project/desktop.py"
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller could not build Cipher." }
    Rename-Item -LiteralPath "dist/Cipher/Cipher.exe" -NewName "CipherRuntime.exe"
    Copy-Item -LiteralPath "target/release/cipher.exe" -Destination "dist/Cipher/Cipher.exe"
    Copy-Item -LiteralPath "target/release/cipher_core.dll" -Destination "dist/Cipher/cipher_core.dll"
    Copy-Item -LiteralPath "scripts/install-studio.ps1" -Destination "dist/Cipher/Install-Studio.ps1"
    if ($Zip) {
        $archive = if ($Version) { "dist/Cipher-$Version-Windows.zip" } else { "dist/Cipher-Windows.zip" }
        Compress-Archive -LiteralPath "dist/Cipher" -DestinationPath $archive -Force
    }
    if ($Installer) {
        if (-not $compiler) {
            $compiler = (Get-Command ISCC.exe -ErrorAction SilentlyContinue).Source
        }
        if (-not $compiler) {
            $compiler = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6/ISCC.exe'
        }
        if (-not (Test-Path -LiteralPath $compiler)) { throw "Install Inno Setup 6 before building the installer." }
        $versionArgs = @()
        if ($Version) { $versionArgs += "/DAppVersion=$Version" }
        & $compiler @versionArgs "scripts/cipher-installer.iss"
        if ($LASTEXITCODE -ne 0) { throw "Inno Setup could not build the installer." }
    }
}
finally {
    Pop-Location
}
