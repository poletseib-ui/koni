# =====================================================================
# KONI · Carregar un equip per USB: firmware + configuració + prova de banc
#
# Ús (a la carpeta koni, amb el TTGO connectat per USB i la SIM posada):
#   powershell -ExecutionPolicy Bypass -File tools\carregar.ps1 KONI-XXXXX
#
# Opcions:
#   -Port COM4      si hi ha més d'un port sèrie
#   -NomesConfig    no torna a carregar el firmware, només la configuració i la prova
#   -CanviarSim     torna a demanar l'APN i el PIN de la SIM
#   -Monitor        només escolta què diu l'equip (Ctrl+C per sortir)
#
# Abans cal haver creat l'equip (simulador › + Nou equip, o node tools/new-device.mjs).
# El token, l'APN i el PIN es llegeixen de tools\devices\KONI-XXXXX.env (ignorat per git)
# i no s'escriuen mai per pantalla. L'APN i el PIN els escriu en Pol la primera vegada.
# =====================================================================
param(
  [Parameter(Position = 0)][string]$Code,
  [string]$Port,
  [switch]$NomesConfig,
  [switch]$CanviarSim,
  [switch]$Monitor,
  [int]$Minuts = 6
)

$root = Split-Path -Parent $PSScriptRoot
$cli = 'C:\Program Files\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe'
$cliCfg = Join-Path $env:USERPROFILE '.arduinoIDE\arduino-cli.yaml'
$fqbn = 'esp32:esp32:esp32'
$sketch = Join-Path $root 'firmware\koni'
$secrets = @()
$script:seen = @()

function Stop-Koni([string]$msg) {
  Write-Host "✗ $msg" -ForegroundColor Red
  if ($script:sp -and $script:sp.IsOpen) { $script:sp.Close() }
  exit 1
}
function Write-Ok([string]$msg) { Write-Host "✓ $msg" -ForegroundColor Green }

function Show-Line([string]$line) {
  foreach ($s in $secrets) { if ($s) { $line = $line.Replace($s, '****') } }
  Write-Host $line
}

# Llegeix línies de l'equip fins que una coincideix amb $pattern (o s'acaba el temps)
function Read-Until([string]$pattern, [int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    try { $line = $script:sp.ReadLine().TrimEnd("`r") } catch { continue }
    Show-Line $line
    $script:seen += $line
    if ($line -match $pattern) { return $line }
  }
  return $null
}

function Send-Koni([string]$cmd, [string]$shown) {
  Write-Host ">> $shown" -ForegroundColor Cyan
  $script:sp.WriteLine($cmd)
  $r = Read-Until '^KONI (OK|ERR)' 8
  if ($r -notmatch '^KONI OK') { Stop-Koni "L'equip no ha acceptat: $shown" }
}

# --- Port sèrie ---------------------------------------------------------
if (-not $Port) {
  $ports = @(Get-CimInstance Win32_PnPEntity |
    Where-Object { $_.Name -match '\(COM\d+\)' -and $_.Name -match 'CH9102|CH340|CP210|USB.*SERIAL|USB Serial' } |
    ForEach-Object { [regex]::Match($_.Name, 'COM\d+').Value })
  if ($ports.Count -eq 0) { Stop-Koni "No trobo el TTGO. Connecta'l per USB (amb un cable de dades)." }
  if ($ports.Count -gt 1) { Stop-Koni "Hi ha més d'un port ($($ports -join ', ')). Indica'l amb -Port COMx." }
  $Port = $ports[0]
}
Write-Ok "TTGO al port $Port"

function Open-Port([bool]$reset) {
  $script:sp = New-Object System.IO.Ports.SerialPort $Port, 115200, 'None', 8, 'One'
  $script:sp.NewLine = "`n"
  $script:sp.Encoding = [Text.Encoding]::UTF8
  $script:sp.ReadTimeout = 500
  $script:sp.DtrEnable = $false
  $script:sp.RtsEnable = $false
  try { $script:sp.Open() } catch { Stop-Koni "No puc obrir $Port. Tanca l'Arduino IDE o qualsevol monitor sèrie." }
  if ($reset) {
    # Reinicia el TTGO (EN baix un moment) perquè obri la finestra de configuració
    $script:sp.RtsEnable = $true
    Start-Sleep -Milliseconds 200
    $script:sp.RtsEnable = $false
  }
}

if ($Monitor) {
  Open-Port $false
  Write-Host "Escoltant $Port (Ctrl+C per sortir)..."
  while ($true) { Read-Until '^\x00$' 3600 | Out-Null }
}

# --- Dades de l'equip -----------------------------------------------------
if ($Code -notmatch '^KONI-[A-Z0-9]{5}$') { Stop-Koni "Indica el codi de l'equip, per exemple: tools\carregar.ps1 KONI-ABCDE" }
$envPath = Join-Path $root "tools\devices\$Code.env"
if (-not (Test-Path $envPath)) { Stop-Koni "No trobo $Code a tools\devices. Crea'l abans (simulador › + Nou equip)." }

$cfg = @{}
foreach ($line in [IO.File]::ReadAllLines($envPath)) {
  $i = $line.IndexOf('=')
  if ($i -gt 0) { $cfg[$line.Substring(0, $i)] = $line.Substring($i + 1) }
}
$token = $cfg['KONI_DEVICE_TOKEN']
if ($token -notmatch '^[0-9a-fA-F]{64}$') { Stop-Koni "El fitxer de $Code no té un token vàlid." }

if ($CanviarSim -or -not $cfg.ContainsKey('KONI_APN')) {
  Write-Host ""
  Write-Host "Dades de la SIM d'aquest equip. Es guarden a tools\devices (no es pugen enlloc)."
  $apnIn = Read-Host "APN (deixa-ho buit perquè faci servir el de la xarxa)"
  $pinSecure = Read-Host "PIN de la SIM (buit si no en té)" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($pinSecure)
  $pinIn = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  if ($pinIn -and $pinIn -notmatch '^\d{4,8}$') { Stop-Koni "El PIN ha de tenir de 4 a 8 xifres." }
  if ($apnIn -match '[\s"]') { Stop-Koni "L'APN no pot tenir espais ni cometes." }
  $lines = @([IO.File]::ReadAllLines($envPath) | Where-Object { $_ -notmatch '^KONI_(APN|SIM_PIN)=' })
  $lines += "KONI_APN=$apnIn"
  $lines += "KONI_SIM_PIN=$pinIn"
  [IO.File]::WriteAllLines($envPath, $lines)
  $cfg['KONI_APN'] = $apnIn
  $cfg['KONI_SIM_PIN'] = $pinIn
}
$apn = $cfg['KONI_APN']
$pin = $cfg['KONI_SIM_PIN']
$secrets = @($token, $token.ToLower(), $pin)

# --- Firmware ---------------------------------------------------------------
if (-not $NomesConfig) {
  if (-not (Test-Path $cli)) { Stop-Koni "No trobo l'Arduino IDE ($cli)." }
  Write-Host ""
  Write-Host "Compilant i carregant el firmware (1-2 min)..."
  $out = & $cli compile --config-file $cliCfg --fqbn $fqbn --upload -p $Port $sketch 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) {
    Write-Host $out
    Stop-Koni "No s'ha pogut carregar el firmware. Si no connecta, mantén premut BOOT mentre comença a carregar."
  }
  Write-Ok "Firmware carregat"
}

# --- Configuració ------------------------------------------------------------
Write-Host ""
Open-Port $true
if (-not (Read-Until '^KONI READY' 20)) { Stop-Koni "L'equip no respon. Prem el botó RST del TTGO i torna-ho a provar." }
Send-Koni "KONI SET TOKEN $token" "KONI SET TOKEN ****"
Send-Koni "KONI SET APN $(if ($apn) { $apn } else { '-' })" "KONI SET APN $(if ($apn) { $apn } else { '(el de la xarxa)' })"
Send-Koni "KONI SET PIN $(if ($pin) { $pin } else { '-' })" "KONI SET PIN $(if ($pin) { '****' } else { '(sense PIN)' })"
Send-Koni "KONI SET CODE $Code" "KONI SET CODE $Code"
$script:sp.WriteLine('KONI INFO')
Read-Until '^KONI INFO' 5 | Out-Null
Write-Ok "Configuració desada a l'equip"

# --- Prova de banc --------------------------------------------------------
Write-Host ""
Write-Host "Prova de banc: mesura 30 s, es connecta i envia (2-4 min)..."
$script:sp.WriteLine('KONI GO')
$result = Read-Until '^KONI RESULT' ($Minuts * 60)
Read-Until '^\[KONI\] A dormir' 30 | Out-Null
$script:sp.Close()

Write-Host ""
Write-Host "================ Resum ================"
$net = $script:seen | Where-Object { $_ -match '^\[KONI\] Xarxa: ' } | Select-Object -Last 1
$netApn = $script:seen | Where-Object { $_ -match '^\[KONI\] APN de la xarxa: ' } | Select-Object -Last 1
$kv = $script:seen | Where-Object { $_ -match '^\[KONI\] Tensio: ' } | Select-Object -Last 1
if ($net) { Write-Host ("  " + ($net -replace '^\[KONI\] ', '')) }
if ($netApn) { Write-Host ("  " + ($netApn -replace '^\[KONI\] ', '')) }
if ($kv) { Write-Ok ("Mesura: " + ($kv -replace '^\[KONI\] Tensio: ', '')) }

# Apunta al simulador (tools\devices\KONI-XXXXX.prep.json) que el TTGO està carregat i ha passat la prova de banc
function Save-Prep([string]$netLine, [string]$rssi) {
  $prepPath = Join-Path $root "tools\devices\$Code.prep.json"
  $prep = $null
  if (Test-Path $prepPath) { try { $prep = [IO.File]::ReadAllText($prepPath) | ConvertFrom-Json } catch { $prep = $null } }
  if (-not $prep) { $prep = New-Object PSObject }
  if (-not $prep.steps) { $prep | Add-Member -Force NoteProperty steps (New-Object PSObject) }
  $now = (Get-Date).ToUniversalTime().ToString('o')
  if (-not $prep.steps.creat) { $prep.steps | Add-Member -Force NoteProperty creat $now }
  $prep.steps | Add-Member -Force NoteProperty token $now
  $prep.steps | Add-Member -Force NoteProperty banc $now
  $fw = ($script:seen | Where-Object { $_ -match '^KONI READY fw=(\S+)' } | Select-Object -Last 1) -replace '^KONI READY fw=(\S+).*$', '$1'
  $xarxa = if ($netLine -match 'Xarxa: (.+?) · ') { $Matches[1] } else { '' }
  $ttgo = New-Object PSObject -Property @{ at = $now; fw = $fw; xarxa = $xarxa; rssi = [int]$rssi }
  $prep | Add-Member -Force NoteProperty ttgo $ttgo
  [IO.File]::WriteAllText($prepPath, ($prep | ConvertTo-Json -Depth 5))
}

if ($result -match '^KONI RESULT OK saved=(-?\d+) thr=([\d.]+) next_s=(\d+) rssi=(-?\d+)') {
  $rssiOk = $Matches[4]
  $h = [math]::Floor([int]$Matches[3] / 3600)
  $m = [math]::Floor(([int]$Matches[3] % 3600) / 60)
  Write-Ok "Lectura rebuda a Supabase ($($Matches[1]) desada)"
  try { Save-Prep $net $rssiOk; Write-Ok "Passos 2 i 3 marcats al simulador" } catch { Write-Host "  (no s'ha pogut apuntar al simulador)" }
  Write-Ok "Llindar $($Matches[2]) kV · pròxim enviament programat d'aquí $h h $m min"
  Write-Host ""
  Write-Host "Ja es pot desconnectar. L'equip queda dormint i mesura cada hora."
  exit 0
}

$step = if ($result -match 'step=(.+)$') { $Matches[1] } else { 'SENSE RESPOSTA' }
$hints = @{
  'MODEM'          = "El mòdem no respon. Mira l'alimentació (bateria o USB) i que l'antena estigui posada."
  'SIM'            = "La SIM no s'ha desbloquejat. Revisa el PIN amb -CanviarSim (compte: 3 errors la bloquegen) i que estigui ben posada."
  'XARXA'          = "No troba xarxa. Mira l'antena, la cobertura i que la SIM estigui activa."
  'DADES (APN)'    = "Té xarxa però no dades. Prova amb un altre APN (-CanviarSim)."
  'TOKEN'          = "El servidor no reconeix el token. Comprova el codi de l'equip."
  'SERVIDOR'       = "El servidor ha respost amb un error. Mira el registre de dalt."
  'SENSE RESPOSTA' = "L'equip no ha acabat la prova a temps. Mira el registre de dalt."
}
Stop-Koni "Prova fallida al pas $step. $($hints[$step])"
