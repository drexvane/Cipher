param(
    [string]$Python = "python",
    [switch]$Zip
)

$ErrorActionPreference = "Stop"
$project = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $project
try {
    & $Python -m PyInstaller --noconfirm --onedir --windowed --name Cipher --specpath build `
        --paths src --hidden-import tabulate --copy-metadata tabulate --collect-data plotly --collect-data scipy `
        --add-data "$project/cipher-ui/index.html:cipher-ui" --add-data "$project/cipher-ui/app.js:cipher-ui" `
        --add-data "$project/cipher-ui/style.css:cipher-ui" --add-data "$project/cipher-ui/config.js:cipher-ui" `
        --add-data "$project/data/sample_datasets:data/sample_datasets" "$project/desktop.py"
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller could not build Cipher." }
    if ($Zip) {
        Compress-Archive -LiteralPath "dist/Cipher" -DestinationPath "dist/Cipher-Windows.zip" -Force
    }
}
finally {
    Pop-Location
}
