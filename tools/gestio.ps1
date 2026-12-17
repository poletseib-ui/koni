# PicaVolt · Gestio d'equips (tools/sim)
#
# L'obre l'acces directe «Gestió PicaVolt» de l'escriptori (el crea tools/crear-acces-directe.ps1).
#   1. Tanca la Gestió que hi hagi engegada al port 5500 (encara que sigui una versió antiga).
#   2. Engega la versió d'aquesta carpeta, amagada (el registre va a tools/sim/gestio.log).
#   3. Quan respon, l'obre al navegador.
# Així sempre tens la versió més nova sense tocar el terminal.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$port = 5500
$url = "http://localhost:$port/sim/"
$log = Join-Path $root 'tools\sim\gestio.log'
$errLog = Join-Path $root 'tools\sim\gestio-errors.log'

Add-Type -AssemblyName PresentationFramework
function Show-Problem([string]$text) {
  [System.Windows.MessageBox]::Show($text, 'Gestió PicaVolt', 'OK', 'Warning') | Out-Null
}

function Get-Listener {
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
}

# 1. Tanca la que hi hagi (només si és Node, és a dir, una Gestió PicaVolt)
foreach ($conn in @(Get-Listener)) {
  $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
  if (-not $proc) { continue }
  if ($proc.ProcessName -ne 'node') {
    Show-Problem "El port $port el fa servir un altre programa ($($proc.ProcessName)). Tanca'l i torna a obrir la Gestió PicaVolt."
    exit 1
  }
  Stop-Process -Id $proc.Id -Force
}
for ($i = 0; $i -lt 40 -and (Get-Listener); $i++) { Start-Sleep -Milliseconds 250 }

# 2. Engega la nova, sense finestra
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
  Show-Problem "No trobo Node.js en aquest ordinador. Cal tenir-lo instal·lat per obrir la Gestió PicaVolt."
  exit 1
}
Start-Process -FilePath $node -ArgumentList 'tools/sim/server.mjs' -WorkingDirectory $root `
  -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError $errLog

# 3. Espera que respongui i obre el navegador
for ($i = 0; $i -lt 60; $i++) {
  try {
    # 127.0.0.1 i no localhost: el servidor només escolta en IPv4 i Windows PowerShell prova primer
    # l'IPv6 (::1) i s'esgota el temps d'espera abans de provar l'IPv4.
    Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/version" -UseBasicParsing -TimeoutSec 3 | Out-Null
    Start-Process $url
    exit 0
  } catch {
    Start-Sleep -Milliseconds 500
  }
}
$detail = if (Test-Path $errLog) { (Get-Content $errLog -Tail 8) -join "`n" } else { '' }
Show-Problem "La Gestió PicaVolt no s'ha pogut engegar.`n`n$detail"
exit 1
