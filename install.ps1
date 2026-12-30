<#
  VTC Translate — installer / setup wizard
  ----------------------------------------
  One command:
      irm https://raw.githubusercontent.com/Hydroxide538/vtc-translate/main/install.ps1 | iex

  Or double-click install.cmd, or run:
      powershell -ExecutionPolicy Bypass -File install.ps1

  What it does
    1. copies the extension into %LOCALAPPDATA%\VTC Translate
    2. finds a local model server (Ollama, LM Studio, llama.cpp, vLLM)
    3. if you have none: offers to install Ollama and picks a model for your hardware
    4. opens the extensions page and tells you the one click left

  It never needs admin rights and never touches the network except to download
  the extension itself and (if you say yes) Ollama + a model.
#>
[CmdletBinding()]
param(
  [ValidateSet('auto', 'ollama', 'lmstudio', 'llamacpp', 'vllm', 'other', 'skip')]
  [string]$Provider = 'auto',
  [string]$Model,
  [string]$Url,
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'VTC Translate'),
  [switch]$NoBrowser,
  [switch]$Topmost,
  [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
$repoZip = 'https://github.com/Hydroxide538/vtc-translate/archive/refs/heads/main.zip'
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

function Get-ModelList([string]$base) {
  foreach ($path in @('/models', '/api/tags')) {
    try {
      $r = Invoke-RestMethod -Uri ($base.TrimEnd('/') + $path) -TimeoutSec 3
      $ids = @()
      if ($r.data)   { $ids = @($r.data   | ForEach-Object { $_.id }) }
      if ($r.models) { $ids = @($r.models | ForEach-Object { if ($_.name) { $_.name } else { $_.model } }) }
      return [pscustomobject]@{ Models = @($ids | Where-Object { $_ }) }
    } catch { }
  }
  return $null   # server not reachable
}

function Get-Hardware {
  $ram = 0
  try { $ram = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB) } catch { }
  $gpu = $null; $vram = 0
  try {
    $line = (& nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>$null | Select-Object -First 1)
    if ($line) {
      $parts = $line -split ','
      $gpu = $parts[0].Trim()
      $mib = [double]($parts[1] -replace '[^\d\.]', '')   # nvidia-smi always reports MiB
      $vram = [math]::Round($mib / 1024)
    }
  } catch { }
  if (-not $gpu) {
    try {
      $vc = Get-CimInstance Win32_VideoController | Sort-Object AdapterRAM -Descending | Select-Object -First 1
      if ($vc) { $gpu = $vc.Name }
    } catch { }
  }
  [pscustomobject]@{ RamGB = $ram; Gpu = $gpu; VramGB = $vram }
}

function Recommend-Model($hw) {
  if ($hw.VramGB -ge 24) { return @('gemma3:27b', 'Best quality — needs 24 GB+ VRAM') }
  if ($hw.VramGB -ge 14 -or $hw.RamGB -ge 32) { return @('gemma3:12b', 'Great quality, comfortable for your hardware') }
  if ($hw.VramGB -ge 7 -or $hw.RamGB -ge 16) { return @('qwen2.5:7b-instruct', 'The sweet spot for translation') }
  if ($hw.VramGB -ge 4 -or $hw.RamGB -ge 8)  { return @('qwen2.5:3b-instruct', 'Small and fast; fits a 4 GB GPU') }
  return @('qwen2.5:1.5b-instruct', 'Lightest useful option')
}

# ---------- 1. gather the extension files ----------

Say ''
Say '  VTC Translate — setup' 'Cyan'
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
  Invoke-WebRequest -Uri $repoZip -OutFile $zip -UseBasicParsing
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

# ---------- 2. find a model server ----------

$candidates = @(
  @{ key = 'ollama';   name = 'Ollama';      url = 'http://127.0.0.1:11434/v1' },
  @{ key = 'lmstudio'; name = 'LM Studio';   url = 'http://127.0.0.1:1234/v1'  },
  @{ key = 'llamacpp'; name = 'llama.cpp';   url = 'http://127.0.0.1:8080/v1'  },
  @{ key = 'vllm';     name = 'vLLM';        url = 'http://127.0.0.1:8000/v1'  }
)

$found = $null; $foundModels = @()
foreach ($c in $candidates) {
  $m = Get-ModelList $c.url
  if ($null -ne $m) {
    $found = $c; $foundModels = $m.Models
    Say ("Found {0} at {1}" -f $c.name, $c.url) 'Green'
    break
  }
}

$chosen = $Provider
if ($chosen -eq 'auto') {
  if ($found) { $chosen = $found.key }
  elseif ($Quiet) { $chosen = 'ollama' }
  else {
    Say ''
    Say 'No local model server answered on this PC (Ollama :11434, LM Studio :1234, llama.cpp :8080, vLLM :8000).' 'Yellow'
    Say '  1) Install Ollama now and pull a model for this PC   (recommended)'
    Say '  2) I already have an OpenAI-compatible server — enter its URL'
    Say '  3) Skip — I will set it up inside the extension later'
    $pick = Ask 'Choose 1, 2 or 3' '1'
    switch ($pick) {
      '2' { $chosen = 'other' }
      '3' { $chosen = 'skip' }
      default { $chosen = 'ollama' }
    }
  }
}

# ---------- 3. Ollama path ----------

$ollamaExe = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'
$recommended = $null
if ($chosen -eq 'ollama') {
  if (-not (Test-Path $ollamaExe)) {
    $cmd = Get-Command ollama -ErrorAction SilentlyContinue
    if ($cmd) { $ollamaExe = $cmd.Source }
  }
  if (-not (Test-Path $ollamaExe)) {
    if ($Quiet -or (AskYesNo 'Ollama is not installed. Install it now with winget?' $true)) {
      Say 'Installing Ollama (winget install Ollama.Ollama)...'
      try {
        & winget install --id Ollama.Ollama -e --accept-package-agreements --accept-source-agreements --silent 2>&1 | ForEach-Object { Say $_ }
      } catch { Say "winget failed: $($_.Exception.Message)" 'Yellow'; Say 'Download it manually: https://ollama.com/download' 'Yellow' }
      if (-not (Test-Path $ollamaExe)) { $cmd = Get-Command ollama -ErrorAction SilentlyContinue; if ($cmd) { $ollamaExe = $cmd.Source } }
    }
  }

  if (Test-Path $ollamaExe) {
    $hw = Get-Hardware
    Say ("This PC: {0} GB RAM, GPU: {1}{2}" -f $hw.RamGB, $(if ($hw.Gpu) { $hw.Gpu } else { 'none detected' }), $(if ($hw.VramGB) { " ($($hw.VramGB) GB VRAM)" } else { '' }))
    $rec = Recommend-Model $hw
    $recommended = $rec[0]
    Say ("Recommended for translation: {0} — {1}" -f $rec[0], $rec[1]) 'Cyan'
    if (-not $Model) { $Model = Ask "Model to pull (Enter = $recommended)" $recommended }

    # make sure the server is up before pulling
    if ($null -eq (Get-ModelList 'http://127.0.0.1:11434/v1')) {
      Say 'Starting Ollama...'
      $app = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama app.exe'
      if (Test-Path $app) { Start-Process -FilePath $app | Out-Null } else { Start-Process -FilePath $ollamaExe -ArgumentList 'serve' -WindowStyle Hidden | Out-Null }
      for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Seconds 1; if ($null -ne (Get-ModelList 'http://127.0.0.1:11434/v1')) { break } }
    }

    Say "Pulling $Model (this can take a few minutes and several GB)..."
    try { & $ollamaExe pull $Model } catch { Say "Pull failed — run it yourself later: ollama pull $Model" 'Yellow' }
  } else {
    Say 'Ollama is still not installed. Set the provider up inside the extension instead.' 'Yellow'
    $chosen = 'skip'
  }
}

# ---------- 4. tell the user what to do in the browser ----------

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
    Say "Extension folder copied to your clipboard." 'Green'
  } catch { }
  Start-Process -FilePath $b.path -ArgumentList $b.url
  Say ''
  Say ("In {0}: turn on Developer mode (top right) -> Load unpacked -> paste the path (Ctrl+V) -> Enter." -f $b.name) 'Cyan'
  Say 'Then click the VTC Translate toolbar icon: the setup page opens by itself.' 'Cyan'
}

# ---------- 5. optional always-on-top panel watcher ----------

$watcher = Join-Path $InstallDir 'Pin-Panel.ps1'

$withWatcher = $Topmost
if (-not $Topmost -and -not $Quiet -and $chosen -ne 'skip') { $withWatcher = AskYesNo 'Keep the floating panel always on top? (adds a tiny background task)' $true }
if ($withWatcher) {
  try {
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $watcher)
    $trigger = New-ScheduledTaskTrigger -AtLogOn
    Register-ScheduledTask -TaskName 'VTC Panel Topmost' -Action $action -Trigger $trigger -Force `
      -Settings (New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries) | Out-Null
    Start-ScheduledTask -TaskName 'VTC Panel Topmost'
    Say 'Always-on-top panel: enabled.' 'Green'
  } catch {
    Say "Could not register the topmost task ($($_.Exception.Message)) — the panel still works, just not pinned." 'Yellow'
  }
}

Say ''
Say 'Done. Summary:' 'Green'
Say ("  extension : {0}" -f $InstallDir)
if ($chosen -ne 'skip') {
  $finalUrl = if ($Url) { $Url } elseif ($found) { $found.url } else { 'http://127.0.0.1:11434/v1' }
  $finalModel = if ($Model) { $Model } elseif ($foundModels.Count) { $foundModels[0] } elseif ($recommended) { $recommended } else { '(choose in Settings)' }
  Say ("  provider  : {0}" -f $chosen)
  Say ("  url       : {0}" -f $finalUrl)
  Say ("  model     : {0}" -f $finalModel)
}
Say '  next      : Load unpacked in your browser, then follow the 3-step setup page.'
