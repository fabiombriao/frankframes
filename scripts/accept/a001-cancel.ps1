param(
  [Parameter(Mandatory=$true)][string]$Entry,
  [Parameter(Mandatory=$true)][string]$AssetHome,
  [Parameter(Mandatory=$true)][string]$Helper,
  [Parameter(Mandatory=$true)][string]$RunDirectory
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
Set-Location $root
$source = Join-Path $root 'packages/producer/src/cef-render.ts'
if (git status --porcelain -- packages/producer/src/cef-render.ts) { throw 'cef-render.ts tem alterações: preserve-as antes de instrumentar.' }
$bytes = [IO.File]::ReadAllBytes($source)
if (Test-Path $RunDirectory) { throw 'O diretório de execução precisa ser novo.' }
New-Item -ItemType Directory -Path $RunDirectory | Out-Null
$run = (Resolve-Path $RunDirectory).Path
$temp = Join-Path $run 'temp'
New-Item -ItemType Directory -Path $temp | Out-Null
$env:A001_ENTRY = (Resolve-Path $Entry).Path
$env:FRANKFRAMES_HOME = (Resolve-Path $AssetHome).Path
$env:FRANKFRAMES_CEF_EXE = (Resolve-Path $Helper).Path
$env:FRANKFRAMES_CEF_TRACE = '1'
$env:TEMP = $temp; $env:TMP = $temp
$env:A001_MARKER = Join-Path $run 'frame0'
$env:A001_OUT = Join-Path $run 'cancel.mp4'
try {
  $text = [IO.File]::ReadAllText($source)
  $old = 'stdout += data; if (stdout.length'
  if (-not $text.Contains($old)) { throw 'Ponto de observação do stdout não encontrado.' }
  $text = 'import { writeFileSync as writeMarker } from "node:fs";' + "`n" + 'function requireMarker() { writeMarker(process.env.A001_MARKER!, "frame 0 Vulkan"); }' + "`n" + $text.Replace($old, 'stdout += data; if (process.env.A001_MARKER && stdout.includes("frame 0 Vulkan")) { requireMarker(); } if (stdout.length')
  [IO.File]::WriteAllText($source, $text)
  node scripts/accept/a001-cancel.ts *> (Join-Path $run 'run.log')
  $code = $LASTEXITCODE
  $log = Get-Content (Join-Path $run 'run.log') -Raw
  Write-Output $log
  if ($code -ne 0 -or $log -match 'EBUSY') { throw "Aceite falhou: código $code ou EBUSY no log." }
} finally {
  [IO.File]::WriteAllBytes($source, $bytes)
}
