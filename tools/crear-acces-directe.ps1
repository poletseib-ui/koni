# PicaVolt · Crea l'accés directe «Gestió PicaVolt» a l'escriptori.
# Ús (a la carpeta koni):  powershell -ExecutionPolicy Bypass -File tools\crear-acces-directe.ps1
# Si mous la carpeta koni, torna-ho a executar.

$root = Split-Path -Parent $PSScriptRoot
$desktop = [Environment]::GetFolderPath('Desktop')
$lnk = Join-Path $desktop 'Gestió PicaVolt.lnk'

$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($lnk)
$s.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$s.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$root\tools\gestio.ps1`""
$s.WorkingDirectory = $root
$s.IconLocation = Join-Path $root 'tools\sim\gestio.ico'
$s.Description = 'Obre la Gestió PicaVolt amb la versió més nova'
$s.WindowStyle = 7  # minimitzada: només es veu un moment
$s.Save()
Write-Output "Accés directe creat: $lnk"
