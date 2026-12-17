param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$ExtraArgs
)

$ErrorActionPreference = "Stop"
$LocalBase = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME ".cache" }
$VenvPython = Join-Path $LocalBase "piano-chord-server\.venv\Scripts\python.exe"
$ServerScript = Join-Path $PSScriptRoot "run_server.py"

if (-not (Test-Path $VenvPython)) {
    Write-Error "Virtualenv Python not found at $VenvPython"
    exit 1
}

& $VenvPython $ServerScript @ExtraArgs
