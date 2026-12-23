<#
  Purim POS - move the server to a new PC, step 1 of 2: run on the OLD server PC (as Administrator).
  Runbook (for the AI agent / technician doing the move): docs/server-migration.md

    migrate-export.ps1 -OutDir E:\purim-move          pause this server and export everything to E:\purim-move
    migrate-export.ps1 -Undo                          roll back: put this server back into service

  Export (default):
    1. stops the Purim POS server (no sale can be written after the dump)
    2. pauses this PC as a server so it cannot come back by itself during the move:
       the Windows-logon shortcut is moved to <install dir>\migration-paused\ and the Cloudflared
       service (online shop tunnel) is stopped and disabled. The database container and its data are NOT touched.
    3. pg_dump -Fc of the database (made inside the container, copied out with docker cp: no binary piping),
       checked with pg_restore --list, SHA-256 written to the manifest
    4. copies backend\.env, backend\.jwt-secret, backend\uploads (product photos, banners, logo)
       and, with -IncludeBackups, backend\backups
    5. copies the Cloudflare tunnel token (from the Cloudflared service) to secrets\cloudflared-token.txt
    6. writes manifest.json: version, migrations applied, exact row count of every table, open shifts,
       last bill time, off-site backup folder - migrate-import.ps1 compares the new PC against it
  The output folder holds secrets (.env, .jwt-secret, tunnel token): keep it on a USB drive / local disk only
  and delete it after the move.

  -Undo: puts the logon shortcut back, re-enables and starts Cloudflared, starts the server.
  Only use -Undo while the NEW server is not in use yet (otherwise sales would split between two databases).

  Exit codes: 0 = done, 1 = failed (nothing was deleted; see logs\migrate-export-*.log)
#>
param(
  [string]$OutDir = '',
  [switch]$IncludeBackups,
  [switch]$Undo,
  [string]$InstallDir = ''
)

$ErrorActionPreference = 'Continue'   # native tools (docker) write to stderr; judge them by exit code
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Say($m)  { Write-Host "    $m" }
function Ok($m)   { Write-Host "    OK  $m" -ForegroundColor Green }
function Warn($m) { Write-Host "    !!  $m" -ForegroundColor Yellow }
function Step($n, $m) { Write-Host ''; Write-Host "[$n] $m" -ForegroundColor Cyan }
function Fail($m) {
  Write-Host ''
  Write-Host "ไม่สำเร็จ: $m" -ForegroundColor Red
  Write-Host 'ยังไม่มีข้อมูลใดถูกลบ (ฐานข้อมูลเครื่องนี้ยังอยู่ครบ)' -ForegroundColor Red
  Write-Host 'แก้ปัญหาแล้วรันใหม่ (ใช้โฟลเดอร์ปลายทางใหม่ที่ว่าง) หรือให้เครื่องนี้กลับมาเป็นเครื่องแม่: migrate-export.ps1 -Undo' -ForegroundColor Red
  try { Stop-Transcript | Out-Null } catch {}
  exit 1
}

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Fail 'กรุณาเปิด PowerShell แบบ Run as administrator' }
if ($env:ProgramW6432) { $env:ProgramFiles = $env:ProgramW6432 }

# Install folder: next to this script (<install>\Installer\Server\setup), else the installer default C:\PurimPOS
# (the script may be run from a USB drive on an older install that does not have it yet).
if (-not $InstallDir) {
  $guess = Join-Path $PSScriptRoot '..\..\..'
  if (Test-Path (Join-Path $guess 'backend\package.json')) { $InstallDir = (Resolve-Path $guess).Path } else { $InstallDir = 'C:\PurimPOS' }
}
$Backend    = Join-Path $InstallDir 'backend'
$SetupDir   = Join-Path $InstallDir 'Installer\Server\setup'
$LogDir     = Join-Path $InstallDir 'logs'
$PausedDir  = Join-Path $InstallDir 'migration-paused'
$Container  = 'pos-purim-db'
$DbUser     = 'pos_admin'
$DbName     = 'pos_purim'
$StartupLnk = Join-Path ([Environment]::GetFolderPath('CommonStartup')) 'Purim POS Server.lnk'
$ControlExe = Join-Path $InstallDir 'Purim POS Server.exe'
if (-not (Test-Path (Join-Path $Backend 'package.json'))) { Fail "ไม่พบโปรแกรม Purim POS ที่ $InstallDir (ระบุ -InstallDir ให้ถูก)" }

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Start-Transcript -Path (Join-Path $LogDir "migrate-export-$Stamp.log") -Append | Out-Null

function Find-Node {
  $c = Get-Command node -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  $p = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  if (Test-Path $p) { return $p }
  return $null
}
function Find-Cloudflared {
  $c = Get-Command cloudflared -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  foreach ($p in @("$env:ProgramFiles\cloudflared\cloudflared.exe", "${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe")) { if (Test-Path $p) { return $p } }
  return $null
}
function Stop-PurimServer {
  Get-Process -Name 'Purim POS Server' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  $node = Find-Node
  $launcher = Join-Path $SetupDir 'purim-server.js'
  if ($node -and (Test-Path $launcher)) { & $node $launcher --stop | Out-Host }
  Start-Sleep -Seconds 3
}
function Test-PortOpen([int]$port) {
  try {
    $c = New-Object Net.Sockets.TcpClient
    $ar = $c.BeginConnect('127.0.0.1', $port, $null, $null)
    $ok = $ar.AsyncWaitHandle.WaitOne(1500) -and $c.Connected
    $c.Close()
    return $ok
  } catch { return $false }
}
# Run SQL through a file copied into the container (no quoting problems with Windows PowerShell 5.1).
function Invoke-Sql([string]$sql, [string]$db = $DbName) {
  $tmp = Join-Path $env:TEMP ("purim-sql-" + [guid]::NewGuid().ToString('N') + '.sql')
  [IO.File]::WriteAllText($tmp, $sql, (New-Object System.Text.UTF8Encoding($false)))
  & docker cp $tmp "${Container}:/tmp/purim-query.sql" | Out-Null
  Remove-Item $tmp -Force -ErrorAction SilentlyContinue
  $out = & docker exec $Container psql -U $DbUser -d $db -v ON_ERROR_STOP=1 -X -q -tA -F '|' -f /tmp/purim-query.sql
  $code = $LASTEXITCODE
  & docker exec $Container rm -f /tmp/purim-query.sql | Out-Null
  if ($code -ne 0) { throw "psql exit $code" }
  # leading comma: keep a one-row result an array (PowerShell would unroll it into a bare string)
  return ,([string[]]@($out | Where-Object { "$_".Trim() -ne '' }))
}

Write-Host '=================================================================' -ForegroundColor Cyan
if ($Undo) { Write-Host '   ย้ายเครื่องแม่: ยกเลิก — ให้เครื่องนี้กลับมาเป็นเครื่องแม่' -ForegroundColor Cyan }
else { Write-Host '   ย้ายเครื่องแม่ ขั้นที่ 1/2: ส่งออกข้อมูลจากเครื่องแม่เดิม' -ForegroundColor Cyan }
Write-Host "   โฟลเดอร์โปรแกรม: $InstallDir" -ForegroundColor Cyan
Write-Host '=================================================================' -ForegroundColor Cyan

# ---------------------------------------------------------------- -Undo
if ($Undo) {
  Step '1/3' 'คืนการเปิดเซิร์ฟเวอร์อัตโนมัติ'
  $paused = Join-Path $PausedDir 'Purim POS Server.lnk'
  if (Test-Path -LiteralPath $paused) { Move-Item -LiteralPath $paused -Destination $StartupLnk -Force; Ok 'คืนทางลัด Startup แล้ว' }
  else { Say 'ไม่มีทางลัดที่พักไว้ (ข้าม)' }

  Step '2/3' 'คืน Cloudflare Tunnel (ร้านออนไลน์)'
  $svc = Get-Service -Name 'Cloudflared' -ErrorAction SilentlyContinue
  if ($svc) {
    Set-Service -Name 'Cloudflared' -StartupType Automatic -ErrorAction SilentlyContinue
    Start-Service -Name 'Cloudflared' -ErrorAction SilentlyContinue
    Ok "Cloudflared: $((Get-Service -Name 'Cloudflared').Status)"
  } else { Say 'ไม่มี service Cloudflared (ข้าม)' }

  Step '3/3' 'เปิดเซิร์ฟเวอร์'
  if (Test-Path $ControlExe) { Start-Process -FilePath $ControlExe -ArgumentList '--autostart' -WorkingDirectory $InstallDir }
  else { Start-Process -FilePath (Join-Path $SetupDir 'start-server.cmd') -WorkingDirectory $SetupDir -WindowStyle Minimized }
  $up = $false
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Seconds 2
    try { $r = Invoke-WebRequest 'http://127.0.0.1:3000/login' -UseBasicParsing -TimeoutSec 3; if ($r.StatusCode -lt 500) { $up = $true; break } } catch {}
  }
  if ($up) { Ok 'เซิร์ฟเวอร์ทำงานแล้ว — เครื่องนี้เป็นเครื่องแม่ตามเดิม' } else { Warn 'เซิร์ฟเวอร์ยังไม่ตอบ — ดู logs\backend.log' }
  Write-Host ''
  Write-Host 'สำคัญ: ปิดเซิร์ฟเวอร์ที่เครื่องใหม่ด้วย ห้ามเปิดเครื่องแม่ 2 เครื่องพร้อมกัน' -ForegroundColor Yellow
  try { Stop-Transcript | Out-Null } catch {}
  exit 0
}

# ---------------------------------------------------------------- export
if (-not $OutDir) { Fail 'ต้องระบุ -OutDir (โฟลเดอร์ปลายทาง เช่น E:\purim-move บนแฟลชไดรฟ์)' }
if (Test-Path $OutDir) {
  if (@(Get-ChildItem -LiteralPath $OutDir -Force -ErrorAction SilentlyContinue).Count -gt 0) { Fail "โฟลเดอร์ $OutDir มีไฟล์อยู่แล้ว — ใช้โฟลเดอร์ใหม่ที่ว่าง" }
} else { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null }
$OutDir = (Resolve-Path $OutDir).Path

Step '1/7' 'ตรวจสอบ Docker และฐานข้อมูล'
& docker info *> $null
if ($LASTEXITCODE -ne 0) { Fail 'Docker ยังไม่ทำงาน — เปิด Docker Desktop ให้ขึ้น Running แล้วรันใหม่' }
& docker start $Container *> $null
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
  & docker exec $Container pg_isready -U $DbUser -d $DbName *> $null
  if ($LASTEXITCODE -eq 0) { $ready = $true; break }
  Start-Sleep -Seconds 2
}
if (-not $ready) { Fail "ฐานข้อมูล ($Container) ไม่ตอบสนอง" }
Ok 'ฐานข้อมูลพร้อม'

Step '2/7' 'หยุดเซิร์ฟเวอร์ (หลังจากนี้หน้าร้านจะขายไม่ได้จนกว่าเครื่องใหม่จะพร้อม)'
Stop-PurimServer
foreach ($p in @(3000, 3001)) { if (Test-PortOpen $p) { Fail "พอร์ต $p ยังเปิดอยู่ — ปิดหน้าต่าง/โปรแกรม Purim POS Server ให้หมดแล้วรันใหม่" } }
$conn = Invoke-Sql "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid();"
if ([int]$conn[0] -gt 0) { Warn "ยังมีโปรแกรมอื่นต่อฐานข้อมูลอยู่ $($conn[0]) การเชื่อมต่อ (เช่น pgAdmin) — ถ้าไม่ใช่ Purim POS ข้ามได้" }
Ok 'หยุดเซิร์ฟเวอร์แล้ว'

Step '3/7' 'พักเครื่องนี้จากการเป็นเครื่องแม่ (ย้อนกลับได้ด้วย -Undo)'
New-Item -ItemType Directory -Force -Path $PausedDir | Out-Null
if (Test-Path -LiteralPath $StartupLnk) { Move-Item -LiteralPath $StartupLnk -Destination (Join-Path $PausedDir 'Purim POS Server.lnk') -Force; Ok 'ปิดการเปิดเซิร์ฟเวอร์อัตโนมัติตอนเข้า Windows' }
else { Say 'ไม่มีทางลัด Startup (ข้าม)' }
$tunnelToken = ''
$svc = Get-Service -Name 'Cloudflared' -ErrorAction SilentlyContinue
if ($svc) {
  # cloudflared "service install <token>" keeps the token on the service command line
  try {
    $imagePath = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Services\Cloudflared' -ErrorAction Stop).ImagePath
    $m = [regex]::Match("$imagePath", '--token\s+"?([A-Za-z0-9_\-=\.\+/]+)')
    if ($m.Success) { $tunnelToken = $m.Groups[1].Value }
  } catch {}
  Stop-Service -Name 'Cloudflared' -Force -ErrorAction SilentlyContinue
  Set-Service -Name 'Cloudflared' -StartupType Disabled -ErrorAction SilentlyContinue
  Ok 'หยุด Cloudflare Tunnel ของเครื่องนี้แล้ว (ร้านออนไลน์จะกลับมาเมื่อเครื่องใหม่ติดตั้ง tunnel)'
} else { Say 'ไม่มี Cloudflare Tunnel บนเครื่องนี้ (ข้าม)' }

Step '4/7' 'สำรองฐานข้อมูล (pg_dump)'
$dumpName = 'database.dump'
& docker exec $Container rm -f "/tmp/$dumpName" | Out-Null
& docker exec $Container pg_dump -U $DbUser -d $DbName -Fc -f "/tmp/$dumpName"
if ($LASTEXITCODE -ne 0) { Fail 'pg_dump ไม่สำเร็จ' }
& docker exec $Container pg_restore --list "/tmp/$dumpName" *> $null
if ($LASTEXITCODE -ne 0) { Fail 'ไฟล์สำรองอ่านไม่ได้ (pg_restore --list ไม่ผ่าน)' }
& docker cp "${Container}:/tmp/$dumpName" (Join-Path $OutDir $dumpName) | Out-Null
& docker exec $Container rm -f "/tmp/$dumpName" | Out-Null
$dumpFile = Join-Path $OutDir $dumpName
if (-not (Test-Path $dumpFile) -or (Get-Item $dumpFile).Length -lt 1000) { Fail 'คัดลอกไฟล์สำรองออกจาก container ไม่สำเร็จ' }
$dumpHash = (Get-FileHash $dumpFile -Algorithm SHA256).Hash.ToLower()
Ok ("database.dump {0:N1} MB" -f ((Get-Item $dumpFile).Length / 1MB))

Step '5/7' 'คัดลอกไฟล์ตั้งค่า รูปสินค้า และกุญแจ'
$filesDir = Join-Path $OutDir 'backend'
New-Item -ItemType Directory -Force -Path $filesDir | Out-Null
foreach ($f in @('.env', '.jwt-secret')) {
  $src = Join-Path $Backend $f
  if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $filesDir -Force; Ok "backend\$f" } else { Warn "ไม่มี backend\$f (ข้าม)" }
}
$dirs = @('uploads')
if ($IncludeBackups) { $dirs += 'backups' }
foreach ($d in $dirs) {
  $src = Join-Path $Backend $d
  if (Test-Path -LiteralPath $src) {
    & robocopy $src (Join-Path $filesDir $d) /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { Fail "คัดลอก backend\$d ไม่สำเร็จ (robocopy $LASTEXITCODE)" }
    $n = @(Get-ChildItem -LiteralPath (Join-Path $filesDir $d) -Recurse -File -ErrorAction SilentlyContinue).Count
    Ok "backend\$d ($n ไฟล์)"
  } else { Say "ไม่มี backend\$d (ข้าม)" }
}
if ($tunnelToken) {
  $secDir = Join-Path $OutDir 'secrets'
  New-Item -ItemType Directory -Force -Path $secDir | Out-Null
  [IO.File]::WriteAllText((Join-Path $secDir 'cloudflared-token.txt'), $tunnelToken, (New-Object System.Text.UTF8Encoding($false)))
  Ok 'token ของ Cloudflare Tunnel -> secrets\cloudflared-token.txt'
} elseif ($svc) { Warn 'อ่าน token ของ Cloudflare Tunnel ไม่ได้ — ที่เครื่องใหม่ต้องคัดลอก token จาก Cloudflare Zero Trust > Networks > Tunnels' }

Step '6/7' 'นับข้อมูลทุกตารางเพื่อตรวจเทียบที่เครื่องใหม่'
try {
  $countRows = Invoke-Sql @"
SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text
FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name;
"@
  $tables = [ordered]@{}
  foreach ($line in $countRows) { $p = "$line".Split('|'); $tables[$p[0]] = [long]$p[1] }
  $migrations = @(Invoke-Sql "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name;")
  $openShifts = (Invoke-Sql "SELECT count(*) FROM shifts WHERE status = 'OPEN';")[0]
  $lastBill = (Invoke-Sql "SELECT coalesce(to_char(max(created_at) AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI:SS'), '') FROM orders;")
  $offsite = (Invoke-Sql "SELECT coalesce(max(backup_offsite_dir), '') FROM store_settings;")
} catch { Fail "นับข้อมูลไม่สำเร็จ ($($_.Exception.Message))" }
$version = ''
$vf = Join-Path $InstallDir 'VERSION.json'
if (Test-Path $vf) { try { $version = (Get-Content $vf -Raw | ConvertFrom-Json).version } catch {} }
Ok "$($tables.Count) ตาราง, migration ล่าสุด: $($migrations[-1])"
if ([int]$openShifts -gt 0) { Warn "มีกะที่ยังไม่ปิด $openShifts กะ (ย้ายไปได้ กะจะยังเปิดอยู่ที่เครื่องใหม่)" }

Step '7/7' 'เขียน manifest.json'
$manifest = [ordered]@{
  format          = 'purim-pos-server-move/1'
  exportedAt      = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ssK')
  sourceComputer  = $env:COMPUTERNAME
  sourceInstallDir = $InstallDir
  version         = $version
  dumpFile        = $dumpName
  dumpSha256      = $dumpHash
  migrations      = $migrations
  tableCounts     = $tables
  openShifts      = [int]$openShifts
  lastBillAt      = "$($lastBill[0])"
  backupOffsiteDir = "$($offsite[0])"
  hasTunnelToken  = [bool]$tunnelToken
  includesBackups = [bool]$IncludeBackups
}
[IO.File]::WriteAllText((Join-Path $OutDir 'manifest.json'), ($manifest | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))
Ok 'manifest.json'

Write-Host ''
Write-Host '=================================================================' -ForegroundColor Green
Write-Host ' ส่งออกข้อมูลเสร็จแล้ว' -ForegroundColor Green
Write-Host "   โฟลเดอร์: $OutDir" -ForegroundColor Green
Write-Host "   บิลล่าสุด: $($lastBill[0])   สินค้า: $($tables['products'])   บิล: $($tables['orders'])   สมาชิก: $($tables['customers'])" -ForegroundColor Green
Write-Host '   เครื่องนี้หยุดเป็นเครื่องแม่แล้ว (ข้อมูลยังอยู่ครบ ย้อนกลับได้: migrate-export.ps1 -Undo)' -ForegroundColor Green
Write-Host '   ต่อไป: ที่เครื่องใหม่ รัน migrate-import.ps1 -FromDir <โฟลเดอร์นี้>' -ForegroundColor Green
Write-Host '   โฟลเดอร์นี้มีรหัสลับของร้าน: เก็บในแฟลชไดรฟ์ ห้ามส่งทางแชท/อีเมล และลบทิ้งหลังย้ายเสร็จ' -ForegroundColor Yellow
Write-Host '=================================================================' -ForegroundColor Green
try { Stop-Transcript | Out-Null } catch {}
exit 0
