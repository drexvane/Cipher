param(
    [string]$Python = "py",
    [string]$RuntimeDirectory = (Join-Path $env:LOCALAPPDATA 'Cipher/studio-runtime')
)

$ErrorActionPreference = "Stop"
$requirements = Join-Path $PSScriptRoot '_internal/studio/requirements.txt'
if (-not (Test-Path -LiteralPath $requirements)) {
    $requirements = Join-Path (Split-Path -Parent $PSScriptRoot) 'studio/requirements.txt'
}
if (-not (Test-Path -LiteralPath $requirements)) { throw "Cipher Studio requirements are missing." }

$runtimePython = Join-Path $RuntimeDirectory 'Scripts/python.exe'
if (-not (Test-Path -LiteralPath $runtimePython)) {
    $pythonArgs = if ($Python -eq 'py') { @('-3.12') } else { @() }
    & $Python @pythonArgs -m venv $RuntimeDirectory
    if ($LASTEXITCODE -ne 0) { throw "Cipher Studio needs a Python 3.12 installation." }
}

& $runtimePython -m pip install --disable-pip-version-check -r $requirements
if ($LASTEXITCODE -ne 0) { throw "Cipher Studio dependencies could not be installed." }
& $runtimePython -m pip check
if ($LASTEXITCODE -ne 0) { throw "Cipher Studio has incompatible dependencies." }
& $runtimePython -c 'import pandas, pyarrow.parquet, streamlit'
if ($LASTEXITCODE -ne 0) { throw "Cipher Studio could not load its table or browser runtime." }
$requirementsHash = (Get-FileHash -LiteralPath $requirements).Hash.ToLowerInvariant()
Set-Content -LiteralPath (Join-Path $RuntimeDirectory '.cipher-studio-ready') -Value $requirementsHash -NoNewline
Write-Output "Cipher Studio is ready: $runtimePython"
