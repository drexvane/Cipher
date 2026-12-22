param(
    [ValidateSet('Run', 'Test', 'Build')]
    [string]$Action = 'Run',
    [string]$Python,
    [switch]$Compatibility
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
if (-not $Compatibility) {
    & "$PSScriptRoot/build-rust.ps1" -Test:($Action -eq 'Test') -Zip:($Action -eq 'Build')
    if ($Action -eq 'Run') { & "$project/dist/Cipher-Rust/Cipher.exe" }
    return
}
$previous = @{}
foreach ($name in 'PATH','CARGO_HOME','RUSTUP_HOME','PYTHONPATH','CARGO_TARGET_DIR','CIPHER_DEV_PYTHON','CIPHER_NATIVE','CIPHER_DEV_PROFILE') {
    $previous[$name] = [Environment]::GetEnvironmentVariable($name)
}
Push-Location -LiteralPath $project
try {
    # A local toolchain is optional. Standard Cargo installations work as well.
    if (Test-Path -LiteralPath 'build/rust/cargo/bin/cargo.exe') {
        $env:CARGO_HOME = "$project/build/rust/cargo"
        $env:RUSTUP_HOME = "$project/build/rust/rustup"
        $env:PATH = "$env:CARGO_HOME/bin;$env:PATH"
    }
    if (-not $Python) {
        $Python = "$project/.venv/Scripts/python.exe"
        if (Test-Path -LiteralPath 'build/rust/python/tools/python.exe') {
            $Python = "$project/build/rust/python/tools/python.exe"
            $env:PYTHONPATH = "$project/.venv/Lib/site-packages;$env:PYTHONPATH"
        }
    }
    $env:PYTHONPATH = "$project/src;$env:PYTHONPATH"
    $env:CARGO_TARGET_DIR = "$project/target"
    switch ($Action) {
        'Run' {
            $env:CIPHER_DEV_PYTHON = (Get-Command $Python).Source
            & cargo run --locked --bin cipher
        }
        'Test' {
            & cargo test --locked --release
            if ($LASTEXITCODE) { throw 'Rust tests failed.' }
            & cargo build --locked --release
            if ($LASTEXITCODE) { throw 'Rust build failed.' }
            $env:CIPHER_NATIVE = '1'
            $env:CIPHER_DEV_PROFILE = 'release'
            & $Python -m pytest tests/test_api_server.py tests/test_workbench.py tests/test_agent_session.py tests/test_universal_agent_e2e.py tests/test_agent_plan.py tests/test_agent_stub.py tests/test_account_auth.py
        }
        'Build' { & "$PSScriptRoot/build-windows.ps1" -Python $Python }
    }
    if ($LASTEXITCODE) { throw "Cipher $Action failed with exit code $LASTEXITCODE." }
}
finally {
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
    }
    Pop-Location
}
