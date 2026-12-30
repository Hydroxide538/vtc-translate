# Keeps the "VTC Translate Panel" window above other windows.
# Started at logon by the scheduled task "VTC Panel Topmost" (see install.ps1).
Add-Type -Namespace Vtc -Name Win -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
public delegate bool EnumProc(IntPtr h, IntPtr p);
"@

$log = Join-Path $PSScriptRoot 'pin-panel.log'
$last = ''

while ($true) {
  [Vtc.Win]::EnumWindows({
    param($h, $p)
    $sb = New-Object System.Text.StringBuilder 256
    [void][Vtc.Win]::GetWindowText($h, $sb, 256)
    if ($sb.ToString() -eq 'VTC Translate Panel' -and [Vtc.Win]::IsWindowVisible($h)) {
      # HWND_TOPMOST, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE
      [void][Vtc.Win]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 0x0013)
      $script:last = $h
    }
    return $true
  }, [IntPtr]::Zero) | Out-Null
  if ($script:last -and (Get-Item $log -ErrorAction SilentlyContinue).Length -lt 131072) {
    "{0} pinned hwnd {1}" -f (Get-Date -Format 'HH:mm:ss'), $script:last | Add-Content -Path $log
    $script:last = ''
  }
  Start-Sleep -Milliseconds 1500
}
