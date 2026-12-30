<#
  VTC Translate - installer / setup wizard
  ----------------------------------------
  One command:
      irm https://raw.githubusercontent.com/Hydroxide538/vtc-translate/main/install.ps1 | iex

  Or double-click install.cmd, or run:
      powershell -ExecutionPolicy Bypass -File install.ps1

  What it does
    1. copies the extension into %LOCALAPPDATA%\VTC Translate
    2. installs vtc-llama.exe (the Rust runner from this repo)
    3. installs llama.cpp (CUDA build when an NVIDIA GPU is present, else CPU)
    4. creates a "VTC Translate Server" shortcut that starts our model
    5. opens the extensions page and copies the folder to your clipboard

  The model (Mdavis99/Hy-MT3-1.8B-UK, 1.2 GB) downloads on the first run of the
  server shortcut, so this script stays small unless it has to fetch llama.cpp.
  It never needs admin rights.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'VTC Translate'),
  [string]$LlamaDir,
  [string]$Model = 'Mdavis99/Hy-MT3-1.8B-UK:Q4_K_M',
  [string]$Repo = 'Hydroxide538/vtc-translate',
  [switch]$CpuOnly,      # force the CPU build of llama.cpp
  [switch]$SkipLlama,    # do not download llama.cpp (use with -LlamaDir)
  [switch]$NoBrowser,
  [switch]$NoShortcut,
  [switch]$Topmost,
  [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch { }
$repoZip = "https://github.com/$Repo/archive/refs/heads/main.zip"
$extFiles = @('manifest.json', 'background.js', 'content.js', 'content.css', 'popup.html', 'popup.js',
              'options.html', 'options.js', 'Pin-Panel.ps1', 'README.md', 'LICENSE', 'icons')

function Say($msg, $color = 'Gray') { if (-not $Quiet) { Write-Host $msg -ForegroundColor $color } }
function Ask($prompt, $default = '') {
  if ($Quiet) { return $default }
  $a = Read-Host $prompt
  if ($null -eq $a) { return $default }          # no more input (piped/scripted run)
  $a = ([string]$a).Trim()
  if (-not $a) { return $default }
  return $a
}
function AskYesNo($prompt, $defaultYes = $true) {
  if ($Quiet) { return $defaultYes }
  $suffix = if ($defaultYes) { '[Y/n]' } else { '[y/N]' }
  $a = Read-Host "$prompt $suffix"
  if ($null -eq $a) { return $defaultYes }
  $a = ([string]$a).Trim().ToLower()
  if (-not $a) { return $defaultYes }
  return ($a -eq 'y' -or $a -eq 'yes')
}

function Get-Json([string]$uri) {
  return Invoke-RestMethod -Uri $uri -UseBasicParsing -TimeoutSec 40 -Headers @{ 'User-Agent' = 'vtc-translate-installer' }
}

function Download([string]$uri, [string]$dest) {
  $old = $ProgressPreference
  $ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is very slow with the progress bar on
  try { Invoke-WebRequest -Uri $uri -OutFile $dest -UseBasicParsing -Headers @{ 'User-Agent' = 'vtc-translate-installer' } }
  finally { $ProgressPreference = $old }
}

function Find-LlamaServer([string[]]$dirs) {
  foreach ($d in $dirs) {
    if (-not $d) { continue }
    $direct = Join-Path $d 'llama-server.exe'
    if (Test-Path $direct) { return (Split-Path $direct -Parent) }
    if (Test-Path $d) {
      $sub = Get-ChildItem $d -Directory -ErrorAction SilentlyContinue |
             Where-Object { Test-Path (Join-Path $_.FullName 'llama-server.exe') } |
             Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if ($sub) { return $sub.FullName }
    }
  }
  $cmd = Get-Command llama-server -ErrorAction SilentlyContinue
  if ($cmd) { return (Split-Path $cmd.Source -Parent) }
  return $null
}

function Get-LlamaRelease([bool]$cuda) {
  $rels = Get-Json 'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=20'
  $binPattern = if ($cuda) { '^llama-b\d+-bin-win-cuda-12\.\d+-x64\.zip$' } else { '^llama-b\d+-bin-win-cpu-x64\.zip$' }
  foreach ($r in $rels) {
    $names = @($r.assets | ForEach-Object { $_.name })
    $bin = $names | Where-Object { $_ -match $binPattern } | Select-Object -First 1
    if (-not $bin) { continue }
    $binUrl = ($r.assets | Where-Object { $_.name -eq $bin }).browser_download_url
    $cudart = $null; $cudartUrl = $null
    if ($cuda) {
      $cudart = $names | Where-Object { $_ -match '^cudart-llama-bin-win-cuda-12\.\d+-x64\.zip$' } | Select-Object -First 1
      if ($cudart) { $cudartUrl = ($r.assets | Where-Object { $_.name -eq $cudart }).browser_download_url }
    }
    return [pscustomobject]@{ Tag = $r.tag_name; Bin = $bin; BinUrl = $binUrl; Cudart = $cudart; CudartUrl = $cudartUrl }
  }
  return $null
}

# ---------- 1. gather the extension files ----------

Say ''
Say '  VTC Translate - setup' 'Cyan'
Say '  --------------------' 'Cyan'

$src = $null
if ($PSScriptRoot -and (Test-Path (Join-Path $PSScriptRoot 'manifest.json'))) {
  $src = $PSScriptRoot
  Say "Using the folder this script is in: $src"
} else {
  Say 'Downloading the extension from GitHub...'
  $tmp = Join-Path $env:TEMP ('vtc-translate-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Path $tmp -Force | Out-Null
  $zip = Join-Path $tmp 'vtc.zip'
  Download $repoZip $zip
  Expand-Archive -Path $zip -DestinationPath $tmp -Force
  $src = (Get-ChildItem $tmp -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'manifest.json') } | Select-Object -First 1).FullName
  if (-not $src) { throw 'Could not unpack the download.' }
}

New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
foreach ($f in $extFiles) {
  $from = Join-Path $src $f
  if (Test-Path $from) {
    if ((Get-Item $from).PSIsContainer) { Copy-Item $from -Destination $InstallDir -Recurse -Force }
    else { Copy-Item $from -Destination $InstallDir -Force }
  }
}
if (-not (Test-Path (Join-Path $InstallDir 'manifest.json'))) { throw "Copy failed: no manifest.json in $InstallDir" }
Say "Extension installed to: $InstallDir" 'Green'

# ---------- 2. the runner ----------

$binDir = Join-Path $InstallDir 'bin'
New-Item -ItemType Directory -Path $binDir -Force | Out-Null
$runner = Join-Path $binDir 'vtc-llama.exe'
if (Test-Path (Join-Path $src 'runner\target\release\vtc-llama.exe')) {
  Copy-Item (Join-Path $src 'runner\target\release\vtc-llama.exe') $runner -Force
  Say "Runner installed from this folder."
} else {
  Say 'Downloading the vtc-llama runner...'
  try {
    Download "https://github.com/$Repo/releases/latest/download/vtc-llama.exe" $runner
    Say "Runner installed: $runner" 'Green'
  } catch {
    Say "Could not download the runner ($($_.Exception.Message))." 'Yellow'
    Say 'You can still start llama-server yourself; see the README.' 'Yellow'
  }
}

# ---------- 3. llama.cpp ----------

$haveCuda = $false
if (-not $CpuOnly) { $haveCuda = [bool](Get-Command nvidia-smi -ErrorAction SilentlyContinue) }

$llama = Find-LlamaServer @($LlamaDir, (Join-Path $InstallDir 'llama.cpp'), 'C:\llama.cpp')
if ($llama) {
  Say "Found llama.cpp: $llama" 'Green'
} elseif ($SkipLlama) {
  Say 'Skipping the llama.cpp download (-SkipLlama).' 'Yellow'
} else {
  $kind = if ($haveCuda) { 'CUDA' } else { 'CPU' }
  $sizeMB = if ($haveCuda) { 800 } else { 30 }
  Say ''
  Say "llama.cpp is not installed. The $kind build is about $sizeMB MB." 'Yellow'
  $go = $Quiet -or (AskYesNo 'Download llama.cpp now?' $true)
  if ($go) {
    $rel = Get-LlamaRelease $haveCuda
    if (-not $rel) { throw 'No llama.cpp Windows build found in the latest releases.' }
    Say ("Downloading {0} from {1}..." -f $rel.Bin, $rel.Tag)
    $llamaTmp = Join-Path $env:TEMP ('vtc-llama-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $llamaTmp -Force | Out-Null
    $binZip = Join-Path $llamaTmp 'llama.zip'
    Download $rel.BinUrl $binZip
    $llama = Join-Path $InstallDir 'llama.cpp'
    New-Item -ItemType Directory -Path $llama -Force | Out-Null
    Expand-Archive -Path $binZip -DestinationPath $llama -Force
    if ($rel.CudartUrl) {
      Say "Downloading the CUDA runtime ($($rel.Cudart))..."
      $cdZip = Join-Path $llamaTmp 'cudart.zip'
      Download $rel.CudartUrl $cdZip
      Expand-Archive -Path $cdZip -DestinationPath $llama -Force
    }
    # the zip may unpack into llama-bNNNNN\ - flatten it so llama-server.exe sits at the top
    $nested = Get-ChildItem $llama -Directory -ErrorAction SilentlyContinue |
              Where-Object { Test-Path (Join-Path $_.FullName 'llama-server.exe') } | Select-Object -First 1
    if ($nested) {
      Get-ChildItem $nested.FullName -Force | ForEach-Object { Move-Item $_.FullName $llama -Force }
      Remove-Item $nested.FullName -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (-not (Test-Path (Join-Path $llama 'llama-server.exe'))) { throw "llama.cpp unpacked but llama-server.exe is missing in $llama" }
    Say "llama.cpp installed: $llama" 'Green'
  }
}

if ($llama) {
  try { [Environment]::SetEnvironmentVariable('VTC_LLAMA_DIR', $llama, 'User') } catch { }
}

# ---------- 4. a shortcut that starts the model server ----------

if ($llama -and -not $NoShortcut -and (Test-Path $runner)) {
  $cmd = Join-Path $InstallDir 'Start-Server.cmd'
  $cmdText = @(
    '@echo off',
    'title VTC Translate Server',
    ('set "VTC_LLAMA_DIR={0}"' -f $llama),
    ('"{0}" serve --model {1}' -f $runner, $Model),
    'echo.',
    'echo The server stopped. Press any key to close this window.',
    'pause >nul'
  ) -join "`r`n"
  Set-Content -Path $cmd -Value $cmdText -Encoding ASCII

  $ws = New-Object -ComObject WScript.Shell
  $targets = @((Join-Path ([Environment]::GetFolderPath('Desktop')) 'VTC Translate Server.lnk'))
  $startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'VTC Translate Server.lnk'
  if (Test-Path (Split-Path $startMenu -Parent)) { $targets += $startMenu }
  foreach ($t in $targets) {
    try {
      $lnk = $ws.CreateShortcut($t)
      $lnk.TargetPath = $cmd
      $lnk.WorkingDirectory = $InstallDir
      $lnk.Description = 'Start the local translation model used by VTC Translate'
      $lnk.Save()
    } catch { Say "Could not create $t ($($_.Exception.Message))" 'Yellow' }
  }
  Say 'Shortcut created: "VTC Translate Server" (desktop + Start menu).' 'Green'
}

# ---------- 5. tell the user what to do in the browser ----------

$browsers = @(
  @{ name = 'Chrome';  path = "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"; url = 'chrome://extensions/' },
  @{ name = 'Edge';    path = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"; url = 'edge://extensions/' },
  @{ name = 'Comet';   path = "$env:LOCALAPPDATA\Perplexity\Comet\Application\comet.exe"; url = 'comet://extensions' },
  @{ name = 'Brave';   path = "$env:ProgramFiles\BraveSoftware\Brave-Browser\Application\brave.exe"; url = 'brave://extensions/' }
) | Where-Object { Test-Path $_.path }

if (-not $NoBrowser -and $browsers.Count -gt 0) {
  Say ''
  Say 'Which browser should I open?' 'Cyan'
  for ($i = 0; $i -lt $browsers.Count; $i++) { Say ("  {0}) {1}" -f ($i + 1), $browsers[$i].name) }
  $choice = Ask 'Number (Enter = first)' '1'
  $idx = 0
  [int]::TryParse($choice, [ref]$idx) | Out-Null
  if ($idx -lt 1 -or $idx -gt $browsers.Count) { $idx = 1 }
  $b = $browsers[$idx - 1]
  try {
    Set-Clipboard -Value $InstallDir
    Say 'Extension folder copied to your clipboard.' 'Green'
  } catch { }
  Start-Process -FilePath $b.path -ArgumentList $b.url
  Say ''
  Say ("In {0}: turn on Developer mode (top right) -> Load unpacked -> paste the path (Ctrl+V) -> Enter." -f $b.name) 'Cyan'
  Say 'Then click the VTC Translate toolbar icon: the setup page opens by itself.' 'Cyan'
}

# ---------- 6. optional always-on-top panel watcher ----------

$watcher = Join-Path $InstallDir 'Pin-Panel.ps1'

$withWatcher = $Topmost
if (-not $Topmost -and -not $Quiet) { $withWatcher = AskYesNo 'Keep the floating panel always on top? (adds a tiny background task)' $true }
if ($withWatcher -and (Test-Path $watcher)) {
  $taskName = 'VTC Panel Topmost'
  $existing = $null
  try { $existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue } catch { }
  if ($existing) {
    Say 'Always-on-top panel: an existing task already handles it, leaving it in place.' 'Green'
  } else {
    try {
      $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $watcher)
      $trigger = New-ScheduledTaskTrigger -AtLogOn
      Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Force `
        -Settings (New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries) | Out-Null
      Start-ScheduledTask -TaskName $taskName
      Say 'Always-on-top panel: enabled.' 'Green'
    } catch {
      Say "Could not register the topmost task ($($_.Exception.Message)) - the panel still works, just not pinned." 'Yellow'
      Say 'Tip: run this installer once from an elevated PowerShell to create the task.' 'Yellow'
    }
  }
}

# ---------- 7. summary ----------

Say ''
Say 'Done. What to do next:' 'Green'
Say ("  1. Double-click ""VTC Translate Server"" on the desktop (first run downloads the 1.2 GB model)." -f '')
Say  '  2. Wait for the "local translation server is ready" banner.'
Say  '  3. Load unpacked in your browser if you have not yet, then open the extension settings.'
Say ("  extension : {0}" -f $InstallDir)
if ($llama) { Say ("  llama.cpp : {0}" -f $llama) }
if (Test-Path $runner) { Say ("  runner    : {0}" -f $runner) }
Say ("  model     : {0}" -f $Model)
Say  '  Settings  : http://127.0.0.1:8077/v1  with model  hy-mt3-uk  (press Test, then Save)'
