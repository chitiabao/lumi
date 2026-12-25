#requires -Version 7.2
[CmdletBinding()]
param(
    [ValidateSet('Full','Lite','Both')][string]$Edition = 'Both',
    [string]$RepackFrom,
    [ValidatePattern('^[A-Za-z0-9]{1,24}$')][string]$TestId
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if (!$IsWindows -or !$env:TEMP) { throw 'Windows required' }
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$web = "$root\web-studio"
$tempRoot = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')
$work = Join-Path $tempRoot ('Lumi-' + [guid]::NewGuid().ToString('N').Substring(0,10))
$outputDir = "$root\release"
$suffix = ''
if ($TestId) {
    $outputDir = "$tempRoot\LumiQA-$TestId"
    $suffix = "-$TestId"
}
$version = (Get-Content "$web\package.json" -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected x.y.z version' }
New-Item -Type Directory $work | Out-Null
Write-Host "Build root: $work"

function Copy-Tree($From, $To, [string[]]$Filters = @()) {
    # robocopy follows junctions by default, materializing standalone outside its build tree.
    robocopy $From $To /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP @Filters
    if ($LASTEXITCODE -ge 8) { throw "Cannot copy $From" }
}
function Get-Checked($Url, $File, $Hash) {
    curl.exe --proto '=https' --proto-redir '=https' --retry 3 -fsSL $Url -o $File
    if ($LASTEXITCODE -or (Get-FileHash $File).Hash -ne $Hash) { throw "Download or SHA-256 mismatch: $Url" }
}
function Add-Notices($Target, $Kind, $Modules) {
    $writer = [IO.StreamWriter]::new("$Target\THIRD-PARTY.txt", $false)
    try {
        if ($Kind -eq 'Full') {
            Get-Checked 'https://raw.githubusercontent.com/nodejs/node/v24.10.0/LICENSE' "$work\node.txt" '537308465103a306d0e3eecf42632b4ff1b48aaaec044e9fc10a78c81fd00b34'
            $writer.WriteLine('Node.js v24.10.0')
            $writer.WriteLine([IO.File]::ReadAllText("$work\node.txt"))
            $writer.WriteLine('Python: python/LICENSE.txt. Package notices: python/Lib/site-packages/*.dist-info/')
            $notices = Get-ChildItem $Modules -File -Recurse | Where-Object Name -Match '^(licen[cs]e|copying|notice|copyright|third.party)([.-].*)?$'
        } else {
            $notices = foreach ($pkg in 'react','react-dom','scheduler','lucide-react','tailwindcss') {
                Get-Item "$Modules\$pkg\LICENSE"
            }
        }
        foreach ($file in $notices) {
            $writer.WriteLine("`n=== $([IO.Path]::GetRelativePath($Modules,$file.FullName)) ===")
            $writer.WriteLine([IO.File]::ReadAllText($file.FullName))
        }
    } finally { $writer.Dispose() }
}
function Build-Studio($Target) {
    $src = "$work\studio-src"
    foreach ($folder in 'app','components','features','lib','public','node_modules') {
        if ($folder -eq 'public' -and !(Test-Path "$web\public")) { continue }
        Copy-Tree "$web\$folder" "$src\$folder" @('/XD','.cache','.vite','/XF','.env*')
    }
    Copy-Item "$web\next.config.ts","$web\tsconfig.json","$web\package.json","$web\package-lock.json" $src
    New-Item -Type Directory "$work\schema\fixtures" | Out-Null
    Copy-Item "$root\schema\fixtures\chip.json" "$work\schema\fixtures"
    $nodeHash = '93d6b1a22733fb035b19649041c0574b1a890df75ebce9d5e6e1bbe35d12b4a8'
    $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
    if ($node -and (Get-FileHash $node).Hash -eq $nodeHash) { Copy-Item $node "$Target\node.exe" }
    else { Get-Checked 'https://nodejs.org/dist/v24.10.0/win-x64/node.exe' "$Target\node.exe" $nodeHash }
    Push-Location $src
    try {
        $env:LUMI_DESKTOP = '1'
        $env:NEXT_TELEMETRY_DISABLED = '1'
        & "$Target\node.exe" node_modules/next/dist/bin/next build
        if ($LASTEXITCODE) { throw 'Next standalone build failed' }
    } finally { Pop-Location }
    Copy-Tree "$src\.next\standalone" "$Target\studio"
    Copy-Tree "$src\.next\static" "$Target\studio\.next\static"
    if (Test-Path "$src\public") { Copy-Tree "$src\public" "$Target\studio\public" }
    foreach ($file in 'server.js','.next\required-server-files.json') {
        $path = "$Target\studio\$file"
        $text = [IO.File]::ReadAllText($path).Replace($src.Replace('\','\\'),'.')
        [IO.File]::WriteAllText($path,$text)
    }
    Add-Notices $Target Full "$src\node_modules"
}
function Build-Python($Target) {
    $env:UV_CACHE_DIR = "$work\uv-cache"
    $env:UV_PYTHON_INSTALL_DIR = "$work\managed"
    $base = "$work\managed\cpython-3.11.14-windows-x86_64-none"
    $python = "$Target\python"
    $site = "$python\Lib\site-packages"
    uv python install 3.11.14-windows-x86_64-none --no-bin --no-registry --no-config
    if ($LASTEXITCODE) { throw 'CPython download failed' }
    uv export --no-config --project $root --locked --no-dev --no-emit-project --no-header --output-file "$work\requirements.txt" | Out-Null
    if ($LASTEXITCODE) { throw 'uv.lock must match pyproject.toml' }
    uv pip install --no-config --python "$base\python.exe" --target "$work\packages" --require-hashes --link-mode copy -r "$work\requirements.txt"
    if ($LASTEXITCODE) { throw 'Python dependencies failed' }
    Copy-Tree $base $python @('/XD','Scripts','include','libs','site-packages','__pycache__','ensurepip','/XF','*.pyc','BUILD')
    Copy-Tree "$work\packages" $site @('/XD',"$work\packages\bin",'__pycache__','/XF','*.pyc','*.whl','.lock')
    # gdstk imports MSVCP140 by its original name. Use the signed DLL in the locked Shapely wheel.
    $runtime = Get-Item "$site\shapely.libs\msvcp140-*.dll"
    if ($runtime.VersionInfo.OriginalFilename -ne 'msvcp140.dll') { throw 'Unexpected C++ runtime' }
    Copy-Item $runtime.FullName "$python\msvcp140.dll"
    Get-Checked 'https://raw.githubusercontent.com/HIPS/autograd/v1.8.0/license.txt' "$site\autograd-1.8.0.dist-info\LICENSE" '026a4de32aeee573f5049220bb9f8cd1ad6a3e1bab3cecb7a28b652c2c6d5099'
    foreach ($dist in Get-ChildItem $site -Directory -Filter '*.dist-info') {
        if (!(Get-ChildItem $dist.FullName -File -Recurse -Include '*license*','*copying*')) { throw "Missing license: $dist" }
    }
    foreach ($folder in 'backend','engine','schema') {
        New-Item -Type Directory "$Target\$folder" | Out-Null
        Copy-Item "$root\$folder\*.py" "$Target\$folder"
    }
    Copy-Item "$root\engine\resource_samples.json" "$Target\engine"
    Copy-Item "$root\schema\lumi.schema.json" "$Target\schema"
    foreach ($sample in 'biased','converter','custom','equal','geometry','joint','router','xor') {
        $dir = New-Item -Type Directory "$Target\examples\photonic\$sample"
        foreach ($file in 'arrays.npz','checksum.json','result.json','state.json') {
            Copy-Item "$root\examples\photonic\$sample\$file" $dir
        }
    }
    Copy-Item "$root\examples\splitter-20-30-50.json" "$Target\examples"
    Push-Location $Target
    try {
        & "$python\python.exe" -B -s -X utf8 -c 'import scipy, gdstk, shapely, backend.main, sys; assert scipy.__version__ == "1.14.1" and sys.maxsize > 2**32; print(sys.version, scipy.__version__)'
        if ($LASTEXITCODE) { throw 'Python smoke check failed' }
    } finally { Pop-Location }
}
function Build-Launcher($Target) {
    & "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "/out:$Target\Lumi.exe" "$PSScriptRoot\Launcher.cs"
    if ($LASTEXITCODE) { throw 'Launcher build failed' }
}
function Pack-Edition($Kind) {
    $stage = "$work\$Kind"
    if ($RepackFrom) {
        $stage = (Resolve-Path "$RepackFrom\$Kind").Path
        if (!$stage.StartsWith("$tempRoot\",[StringComparison]::OrdinalIgnoreCase)) { throw 'Repack only from TEMP' }
    } else {
        New-Item -Type Directory $stage | Out-Null
        if ($Kind -eq 'Full') {
            Build-Studio $stage
            Build-Python $stage
            Build-Launcher $stage
        } else {
            Copy-Item "$root\release\web\index.html" $stage
            Add-Notices $stage Lite "$web\node_modules"
        }
    }
    $files = if ($Kind -eq 'Full') { 'Lumi.exe','node.exe','studio\server.js','python\python.exe','python\msvcp140.dll','backend\main.py','engine\solver.py','schema\__init__.py','examples\photonic\xor\result.json' } else { 'index.html' }
    Copy-Item "$root\LICENSE" "$stage\LICENSE" -Force
    foreach ($file in (@($files) + 'THIRD-PARTY.txt' + 'LICENSE')) {
        if (!(Test-Path "$stage\$file" -PathType Leaf)) { throw "Missing $file" }
    }
    if (Get-ChildItem $stage -Force -Recurse | Where-Object { ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $_.Name -match '^(\.env($|\.)|\.venv$|__pycache__$|pyvenv.cfg$|\.npmrc$|.*\.pyc$)' } | Select-Object -First 1) { throw 'Unsafe stage contents' }
    if ($Kind -eq 'Lite' -and ((Get-ChildItem $stage -Force).Count -ne 3 -or !(Get-Item "$stage\index.html").Length -or (Get-FileHash "$stage\index.html").Hash -ne (Get-FileHash "$root\release\web\index.html").Hash)) { throw 'Lite payload mismatch' }
    Write-Host "Stage ready: $stage"
    $name = "lumi-$Kind-Setup-x64.exe"
    $defines = @("/DEDITION=$Kind","/DVERSION=$version","/DSUFFIX=$suffix","/DPAYLOAD=$stage","/DOUTPUT=$work\$name")
    if ($TestId) { $defines += "/DTESTROOT=$outputDir" }
    & "$work\nsis-3.11\Bin\makensis.exe" /V3 /INPUTCHARSET UTF8 @defines "$PSScriptRoot\installer.nsi"
    if ($LASTEXITCODE) { throw 'NSIS compilation failed' }
    New-Item -Type Directory $outputDir -Force | Out-Null
    Copy-Item "$work\$name" "$outputDir\$name" -Force
    Get-Item "$outputDir\$name" | Select-Object FullName,Length,@{Name='SHA256'; Expression={(Get-FileHash $_.FullName).Hash}} | Format-List
}

$keys = 'TEMP','TMP','UV_CACHE_DIR','UV_PYTHON_INSTALL_DIR','LUMI_DESKTOP','NEXT_TELEMETRY_DISABLED','MPLCONFIGDIR','LUMI_DATA_DIR','PYTHONPATH','PYTHONHOME','NODE_OPTIONS','NODE_PATH','NODE_ENV'
$saved = @{}
foreach ($key in $keys) { $saved[$key] = [Environment]::GetEnvironmentVariable($key) }
Push-Location $work
try {
    $env:TEMP = $env:TMP = $work
    $env:MPLCONFIGDIR = "$work\mpl"
    $env:LUMI_DATA_DIR = "$work\data"
    $env:PYTHONPATH = $env:PYTHONHOME = $env:NODE_OPTIONS = $env:NODE_PATH = $env:NODE_ENV = $null
    # Published SHA-256: https://sourceforge.net/projects/nsis/files/NSIS%203/3.11/
    Get-Checked 'https://downloads.sourceforge.net/project/nsis/NSIS%203/3.11/nsis-3.11.zip' "$work\nsis.zip" 'c7d27f780ddb6cffb4730138cd1591e841f4b7edb155856901cdf5f214394fa1'
    Expand-Archive "$work\nsis.zip" $work
    if ($Edition -ne 'Lite') { Pack-Edition Full }
    if ($Edition -ne 'Full') { Pack-Edition Lite }
} finally {
    Pop-Location
    foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
}
