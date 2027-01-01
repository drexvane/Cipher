param([switch]$Test, [switch]$Zip, [switch]$Installer, [string]$Plotly = 'dist/web/plotly.min.js')
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $project
$previous = @{}
foreach ($name in 'PATH','CARGO_HOME','RUSTUP_HOME','CARGO_TARGET_DIR','CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS','CC_x86_64_pc_windows_gnu','AR_x86_64_pc_windows_gnu') {
    $previous[$name] = [Environment]::GetEnvironmentVariable($name)
}
try {
    $env:CARGO_TARGET_DIR = "$project/target"
    if (Test-Path -LiteralPath 'build/rust/cargo/bin/cargo.exe') {
        $env:CARGO_HOME = "$project/build/rust/cargo"
        $env:RUSTUP_HOME = "$project/build/rust/rustup"
        $env:PATH = "$env:CARGO_HOME/bin;$env:PATH"
        $tools = "$env:RUSTUP_HOME/toolchains/stable-x86_64-pc-windows-gnu/lib/rustlib/x86_64-pc-windows-gnu/bin"
        if (Test-Path -LiteralPath "$tools/rust-lld.exe") {
            $env:PATH = "$tools/self-contained;$project/build/rust/gnu/mingw64/bin;$env:PATH"
            $lld = (Get-Item -LiteralPath "$tools/rust-lld.exe").FullName
            $env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS = "-C linker=$lld -C linker-flavor=ld.lld -C link-self-contained=yes"
            if (Test-Path -LiteralPath 'build/rust/zigcc.exe') {
                $env:CC_x86_64_pc_windows_gnu = "$project/build/rust/zigcc.exe"
                $env:AR_x86_64_pc_windows_gnu = "$project/build/rust/gnu/mingw64/bin/ar.exe"
            }
        }
    }
    if ($Test) {
        & cargo test --release --locked --bin cipher-rust --lib
        if ($LASTEXITCODE) { throw 'Rust tests failed' }
    }
    & cargo build --release --locked --bin cipher-rust --bin cipher-cli
    if ($LASTEXITCODE) { throw 'Rust build failed' }
    $stage = 'dist/Cipher-Rust'
    New-Item -ItemType Directory -Force -Path "$stage/cipher-ui","$stage/data/sample_datasets","$stage/licenses","$stage/studio/data" | Out-Null
    Copy-Item -LiteralPath 'studio/data/northwind.db','studio/data/dirty_dataset.csv','studio/data/bike_sales_data.csv' -Destination "$stage/studio/data" -Force
    Copy-Item -LiteralPath 'target/release/cipher-rust.exe' -Destination "$stage/Cipher.exe" -Force
    Copy-Item -LiteralPath 'target/release/cipher-cli.exe' -Destination "$stage/cipher-cli.exe" -Force
    if ((& rustc -vV) -match 'host: x86_64-pc-windows-gnu') {
        $loader = Get-ChildItem 'target/release/build/webview2-com-sys/*/out/x64/WebView2Loader.dll' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if (-not $loader) { throw 'Missing WebView2 loader' }
        Copy-Item -LiteralPath $loader.FullName -Destination "$stage/WebView2Loader.dll" -Force
    }
    foreach ($asset in 'index.html','app.js','config.js','style.css','cipher-delimited.js','cipher-match.mjs','ocean-reflection.svg','cipher-logo.svg','PublicSans-Variable-latin.woff2','GeistMono-Variable.woff2') {
        Copy-Item -LiteralPath "cipher-ui/$asset" -Destination "$stage/cipher-ui/$asset" -Force
    }
    if (-not (Test-Path -LiteralPath $Plotly)) {
        $Plotly = "target/plotly.min.js"
        if (-not (Test-Path -LiteralPath $Plotly)) {
            Invoke-WebRequest 'https://cdn.plot.ly/plotly-4.1.1.min.js' -OutFile $Plotly
        }
        if ((Get-FileHash $Plotly).Hash -ne '3B6E15D45DBB7FCA5BD2094291E961DDC5472CD887009E6009A56DAB668D721F') {
            throw 'Plotly checksum mismatch. Supply a verified local copy with -Plotly.'
        }
    }
    Copy-Item -LiteralPath $Plotly -Destination "$stage/cipher-ui/plotly.min.js" -Force
    Copy-Item -Path 'data/sample_datasets/*.csv' -Destination "$stage/data/sample_datasets" -Force
    Copy-Item -Path 'licenses/*' -Destination "$stage/licenses" -Force
    $unexpected = Get-ChildItem -LiteralPath $stage -File -Recurse | Where-Object {
        $_.Name -match 'python|CipherRuntime|\.py[cd]?$' -or
        ($_.Extension -in '.exe','.dll' -and $_.Name -notin 'Cipher.exe','cipher-cli.exe','WebView2Loader.dll')
    }
    if ($unexpected) { throw 'Unexpected runtime files in the Rust distribution. Use a clean output folder.' }
    if ($Zip) {
        Compress-Archive -LiteralPath $stage -DestinationPath 'dist/Cipher-Rust-Windows.zip' -Force
    }
    if ($Installer) {
        $compiler = (Get-Command ISCC.exe -ErrorAction SilentlyContinue).Source
        if (-not $compiler) { $compiler = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6/ISCC.exe' }
        if (-not (Test-Path -LiteralPath $compiler)) { throw 'Inno Setup 6 is required to build the installer.' }
        & $compiler '/Qp' 'scripts/cipher-rust.iss'
        if ($LASTEXITCODE) { throw 'Could not build the Rust installer.' }
    }
    Write-Output "Built $stage/Cipher.exe"
}
finally {
    foreach ($name in $previous.Keys) {
        if ($null -eq $previous[$name]) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
        else { [Environment]::SetEnvironmentVariable($name,$previous[$name],'Process') }
    }
    Pop-Location
}
