<#
  Purim POS - move the server to a new PC, step 2 of 2: run on the NEW server PC (as Administrator),
  AFTER Purim-POS-Server-Setup.exe has finished there (same or newer version than the old PC).
  Runbook (for the AI agent / technician doing the move): docs/server-migration.md

    migrate-import.ps1 -FromDir E:\purim-move

  The folder is the one migrate-export.ps1 wrote on the old PC. This script:
    1. checks the folder: manifest.json, SHA-256 of database.dump, pg_restore --list, and that this program
       version knows every migration the old database has (an older program must not open a newer database)
    2. refuses when this PC's database already has sales or shifts (it is not a fresh install) unless -Force;
       a pg_dump of the current database is always saved to backend\backups\pre-migrate-<time>.dump first
    3. stops the server, drops and re-creates the pos_purim database, pg_restore --single-transaction
       (all or nothing; the dump is copied into the container, no binary piping)
    4. copies backend\.env (the new one is kept as .env.before-migrate), .jwt-secret, uploads, backups
    5. node scripts\prepare-database.js (applies newer migrations when this version is newer)
    6. compares the row count of every table with the old PC (manifest.json); any difference = failure
       when both PCs run the same migrations
    7. starts the server, waits for /login
    8. installs the Cloudflare Tunnel with secrets\cloudflared-token.txt (skip with -SkipTunnel)
  Exit codes: 0 = done and verified, 1 = failed (see logs\migrate-import-*.log)
#>
param(
  [string]$FromDir = '',
  [switch]$Force,
  [switch]$SkipTunnel,
  [string]$InstallDir = ''
)

$ErrorActionPreference = 'Continue'   # native tools (docker/node) write to stderr; judge them by exit code
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Say($m)  { Write-Host "    $m" }
function Ok($m)   { Write-Host "    OK  $m" -ForegroundColor Green }
function Warn($m) { Write-Host "    !!  $m" -ForegroundColor Yellow }
function Step($n, $m) { Write-Host ''; Write-Host "[$n] $m" -ForegroundColor Cyan }
function Fail($m) {
  Write-Host ''
  Write-Host "ไม่สำเร็จ: $m" -ForegroundColor Red
  Write-Host 'เครื่องแม่เดิมยังมีข้อมูลครบ: ถ้าต้องการกลับไปใช้เครื่องเดิม รัน migrate-export.ps1 -Undo ที่เครื่องเดิม' -ForegroundColor Red
  try { Stop-Transcript | Out-Null } catch {}
  exit 1
}

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Fail 'กรุณาเปิด PowerShell แบบ Run as administrator' }
if ($env:ProgramW6432) { $env:ProgramFiles = $env:ProgramW6432 }

if (-not $InstallDir) {
  $guess = Join-Path $PSScriptRoot '..\..\..'
  if (Test-Path (Join-Path $guess 'backend\package.json')) { $InstallDir = (Resolve-Path $guess).Path } else { $InstallDir = 'C:\PurimPOS' }
}
$Backend    = Join-Path $InstallDir 'backend'
$SetupDir   = Join-Path $InstallDir 'Installer\Server\setup'
$LogDir     = Join-Path $InstallDir 'logs'
$Container  = 'pos-purim-db'
$DbUser     = 'pos_admin'
$DbName     = 'pos_purim'
$ControlExe = Join-Path $InstallDir 'Purim POS Server.exe'
if (-not (Test-Path (Join-Path $Backend 'node_modules\.prisma'))) { Fail "ยังไม่ได้ติดตั้งโปรแกรมที่ $InstallDir ให้เสร็จ — รัน Purim-POS-Server-Setup.exe ให้จบก่อน" }

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Start-Transcript -Path (Join-Path $LogDir "migrate-import-$Stamp.log") -Append | Out-Null

function Find-Node {
  $c = Get-Command node -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  $p = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  if (Test-Path $p) { return $p }
  return $null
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
$CountSql = @"
SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text
FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name;
"@
function Get-EnvValue([string]$file, [string]$key) {
  if (-not (Test-Path -LiteralPath $file)) { return '' }
  foreach ($line in (Get-Content -LiteralPath $file -Encoding UTF8)) {
    $m = [regex]::Match($line, "^\s*$key\s*=\s*(.*)$")
    if ($m.Success) { return $m.Groups[1].Value.Trim().Trim('"').Trim("'") }
  }
  return ''
}

Write-Host '=================================================================' -ForegroundColor Cyan
Write-Host '   ย้ายเครื่องแม่ ขั้นที่ 2/2: นำข้อมูลเข้าเครื่องแม่ใหม่' -ForegroundColor Cyan
Write-Host "   โฟลเดอร์โปรแกรม: $InstallDir" -ForegroundColor Cyan
Write-Host '=================================================================' -ForegroundColor Cyan

# ---------------------------------------------------------------- 1. the export folder
Step '1/8' 'ตรวจสอบโฟลเดอร์ข้อมูลจากเครื่องเดิม'
if (-not $FromDir) { Fail 'ต้องระบุ -FromDir (โฟลเดอร์ที่ได้จาก migrate-export.ps1)' }
$ManifestFile = Join-Path $FromDir 'manifest.json'
if (-not (Test-Path -LiteralPath $ManifestFile)) { Fail "ไม่พบ manifest.json ใน $FromDir" }
$FromDir = (Resolve-Path $FromDir).Path
try { $manifest = Get-Content -LiteralPath $ManifestFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { Fail 'อ่าน manifest.json ไม่ได้' }
if ($manifest.format -ne 'purim-pos-server-move/1') { Fail "manifest.json ไม่ใช่รูปแบบที่รู้จัก ($($manifest.format))" }
$DumpFile = Join-Path $FromDir $manifest.dumpFile
if (-not (Test-Path -LiteralPath $DumpFile)) { Fail "ไม่พบ $($manifest.dumpFile)" }
$hash = (Get-FileHash -LiteralPath $DumpFile -Algorithm SHA256).Hash.ToLower()
if ($hash -ne $manifest.dumpSha256) { Fail 'ไฟล์ database.dump ไม่ตรงกับตอนส่งออก (ไฟล์เสียระหว่างคัดลอก) — คัดลอกใหม่จากเครื่องเดิม' }
Ok "database.dump ตรงกับเครื่องเดิม (ส่งออกเมื่อ $($manifest.exportedAt) จาก $($manifest.sourceComputer), เวอร์ชัน $($manifest.version))"

$codeMigrations = @(Get-ChildItem -LiteralPath (Join-Path $Backend 'prisma\migrations') -Directory | ForEach-Object { $_.Name })
$unknown = @($manifest.migrations | Where-Object { $codeMigrations -notcontains $_ })
if ($unknown.Count -gt 0) {
  Fail ("ฐานข้อมูลเครื่องเดิมใหม่กว่าโปรแกรมเครื่องนี้ (ไม่รู้จัก: " + ($unknown -join ', ') + ') — ติดตั้ง Server Setup เวอร์ชันล่าสุดที่เครื่องนี้ก่อน')
}
$newerMigrations = @($codeMigrations | Where-Object { $manifest.migrations -notcontains $_ })
if ($newerMigrations.Count -gt 0) { Say ("โปรแกรมเครื่องนี้ใหม่กว่า: จะอัปเดตโครงสร้างฐานข้อมูลเพิ่ม " + $newerMigrations.Count + ' รายการหลังนำเข้า') }
else { Ok 'เวอร์ชันโครงสร้างฐานข้อมูลตรงกับเครื่องเดิม' }

# ---------------------------------------------------------------- 2. this PC's database
Step '2/8' 'ตรวจสอบฐานข้อมูลของเครื่องนี้'
& docker info *> $null
if ($LASTEXITCODE -ne 0) { Fail 'Docker ยังไม่ทำงาน — เปิด Docker Desktop ให้ขึ้น Running แล้วรันใหม่' }
& docker start $Container *> $null
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
  & docker exec $Container pg_isready -U $DbUser -d $DbName *> $null
  if ($LASTEXITCODE -eq 0) { $ready = $true; break }
  Start-Sleep -Seconds 2
}
if (-not $ready) { Fail "ฐานข้อมูล ($Container) ไม่ตอบสนอง — รัน Server Setup ให้จบก่อน" }
& docker cp $DumpFile "${Container}:/tmp/purim-move.dump" | Out-Null
& docker exec $Container pg_restore --list /tmp/purim-move.dump *> $null
if ($LASTEXITCODE -ne 0) { Fail 'ไฟล์ database.dump อ่านไม่ได้ (pg_restore --list ไม่ผ่าน)' }
Ok 'ไฟล์สำรองอ่านได้'

$hasUsers = (Invoke-Sql "SELECT to_regclass('public.users') IS NOT NULL;")[0]
if ($hasUsers -eq 't') {
  $used = (Invoke-Sql "SELECT (SELECT count(*) FROM orders) + (SELECT count(*) FROM shifts);")[0]
  if ([long]$used -gt 0 -and -not $Force) {
    Fail "ฐานข้อมูลเครื่องนี้มีบิล/กะอยู่แล้ว ($used รายการ) — ไม่ใช่เครื่องที่เพิ่งติดตั้ง ถ้าแน่ใจว่าจะเขียนทับให้รันใหม่พร้อม -Force"
  }
  $BackupDir = Join-Path $Backend 'backups'
  New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
  $pre = "pre-migrate-$Stamp.dump"
  & docker exec $Container pg_dump -U $DbUser -d $DbName -Fc -f "/tmp/$pre"
  if ($LASTEXITCODE -ne 0) { Fail 'สำรองฐานข้อมูลเดิมของเครื่องนี้ไม่สำเร็จ' }
  & docker cp "${Container}:/tmp/$pre" (Join-Path $BackupDir $pre) | Out-Null
  & docker exec $Container rm -f "/tmp/$pre" | Out-Null
  if (-not (Test-Path (Join-Path $BackupDir $pre))) { Fail 'คัดลอกไฟล์สำรองไม่สำเร็จ' }
  Ok "สำรองฐานข้อมูลเดิมของเครื่องนี้: backend\backups\$pre"
}

# ---------------------------------------------------------------- 3. restore
Step '3/8' 'หยุดเซิร์ฟเวอร์และนำข้อมูลเข้า'
Get-Process -Name 'Purim POS Server' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
$node = Find-Node
if (-not $node) { Fail 'ไม่พบ Node.js — รัน Server Setup ให้จบก่อน' }
& $node (Join-Path $SetupDir 'purim-server.js') --stop | Out-Host
Start-Sleep -Seconds 3
foreach ($p in @(3000, 3001)) { if (Test-PortOpen $p) { Fail "พอร์ต $p ยังเปิดอยู่ — ปิดโปรแกรม Purim POS Server ให้หมดแล้วรันใหม่" } }

try {
  $null = Invoke-Sql "DROP DATABASE IF EXISTS $DbName WITH (FORCE);" 'postgres'
  $null = Invoke-Sql "CREATE DATABASE $DbName OWNER $DbUser;" 'postgres'
} catch { Fail "สร้างฐานข้อมูลใหม่ไม่สำเร็จ ($($_.Exception.Message))" }
& docker exec $Container pg_restore -U $DbUser -d $DbName --no-owner --single-transaction /tmp/purim-move.dump
$restoreCode = $LASTEXITCODE
& docker exec $Container rm -f /tmp/purim-move.dump | Out-Null
if ($restoreCode -ne 0) { Fail "pg_restore ไม่สำเร็จ (exit $restoreCode) — ฐานข้อมูลเครื่องนี้ว่างอยู่ แก้ปัญหาแล้วรันใหม่ได้เลย" }
Ok 'นำข้อมูลเข้าฐานข้อมูลแล้ว'

# ---------------------------------------------------------------- 4. files
Step '4/8' 'คัดลอกไฟล์ตั้งค่า รูปสินค้า และกุญแจ'
$srcBackend = Join-Path $FromDir 'backend'
$envFile = Join-Path $Backend '.env'
$srcEnv = Join-Path $srcBackend '.env'
if (Test-Path -LiteralPath $srcEnv) {
  $newUrl = Get-EnvValue $envFile 'DATABASE_URL'
  $oldUrl = Get-EnvValue $srcEnv 'DATABASE_URL'
  if (Test-Path -LiteralPath $envFile) { Copy-Item -LiteralPath $envFile -Destination (Join-Path $Backend '.env.before-migrate') -Force }
  Copy-Item -LiteralPath $srcEnv -Destination $envFile -Force
  Ok 'backend\.env (ของเดิมเครื่องนี้เก็บไว้ที่ backend\.env.before-migrate)'
  if ($newUrl -and $oldUrl -and $newUrl -ne $oldUrl) {
    # the database of THIS PC is the Docker one the installer made; keep its address
    $lines = @(Get-Content -LiteralPath $envFile -Encoding UTF8 | Where-Object { $_ -notmatch '^\s*DATABASE_URL\s*=' })
    $lines = @("DATABASE_URL=`"$newUrl`"") + $lines
    [IO.File]::WriteAllText($envFile, (($lines -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
    Warn 'DATABASE_URL ของเครื่องเดิมต่างจากเครื่องนี้ — ใช้ค่าของเครื่องนี้'
  }
} else { Warn 'ไม่มี .env จากเครื่องเดิม (ใช้ของเครื่องนี้)' }
$srcJwt = Join-Path $srcBackend '.jwt-secret'
if (Test-Path -LiteralPath $srcJwt) { Copy-Item -LiteralPath $srcJwt -Destination $Backend -Force; Ok 'backend\.jwt-secret (ผู้ใช้ที่ล็อกอินอยู่ไม่ต้องล็อกอินใหม่)' }
foreach ($d in @('uploads', 'backups')) {
  $src = Join-Path $srcBackend $d
  if (Test-Path -LiteralPath $src) {
    & robocopy $src (Join-Path $Backend $d) /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { Fail "คัดลอก backend\$d ไม่สำเร็จ (robocopy $LASTEXITCODE)" }
    Ok "backend\$d"
  }
}

# ---------------------------------------------------------------- 5. migrations
Step '5/8' 'อัปเดตโครงสร้างฐานข้อมูล (prepare-database)'
$env:PRISMA_HIDE_UPDATE_MESSAGE = '1'
Push-Location $Backend
& $node 'scripts\prepare-database.js'
$prepCode = $LASTEXITCODE
Pop-Location
if ($prepCode -ne 0) { Fail 'prepare-database.js ไม่สำเร็จ (ดูข้อความด้านบน)' }
Ok 'โครงสร้างฐานข้อมูลพร้อม'

# ---------------------------------------------------------------- 6. compare with the old PC
Step '6/8' 'ตรวจนับข้อมูลเทียบกับเครื่องเดิม'
try { $rows = Invoke-Sql $CountSql } catch { Fail 'นับข้อมูลไม่ได้' }
$now = @{}
foreach ($line in $rows) { $p = "$line".Split('|'); $now[$p[0]] = [long]$p[1] }
$diffs = @()
foreach ($prop in $manifest.tableCounts.PSObject.Properties) {
  $before = [long]$prop.Value
  $after = if ($now.ContainsKey($prop.Name)) { $now[$prop.Name] } else { -1 }
  if ($prop.Name -eq '_prisma_migrations') { continue }   # grows when this version adds migrations
  if ($after -ne $before) { $diffs += "$($prop.Name): เครื่องเดิม $before / เครื่องนี้ $after" }
}
if ($diffs.Count -gt 0) {
  foreach ($d in $diffs) { Warn $d }
  if ($newerMigrations.Count -eq 0) { Fail 'จำนวนข้อมูลไม่ตรงกับเครื่องเดิม — ห้ามเปิดใช้งาน ตรวจสอบก่อน (log อยู่ในโฟลเดอร์ logs)' }
  Warn 'จำนวนต่างกันเพราะเครื่องนี้มีการอัปเดตโครงสร้างเพิ่ม — ตรวจตารางที่ต่างข้างบนว่าสมเหตุผล'
} else { Ok "ข้อมูลครบทุกตาราง ($($manifest.tableCounts.PSObject.Properties.Name.Count) ตาราง)" }
$lastBill = (Invoke-Sql "SELECT coalesce(to_char(max(created_at) AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI:SS'), '') FROM orders;")
if ("$($lastBill[0])" -ne "$($manifest.lastBillAt)") { Fail "บิลล่าสุดไม่ตรง (เครื่องเดิม $($manifest.lastBillAt) / เครื่องนี้ $($lastBill[0]))" }
Ok "บิลล่าสุด: $($lastBill[0])"

# ---------------------------------------------------------------- 7. start
Step '7/8' 'เปิดเซิร์ฟเวอร์'
if (Test-Path $ControlExe) { Start-Process -FilePath $ControlExe -ArgumentList '--autostart' -WorkingDirectory $InstallDir }
else { Start-Process -FilePath (Join-Path $SetupDir 'start-server.cmd') -WorkingDirectory $SetupDir -WindowStyle Minimized }
$up = $false
for ($i = 0; $i -lt 90; $i++) {
  Start-Sleep -Seconds 2
  try { $r = Invoke-WebRequest 'http://127.0.0.1:3000/login' -UseBasicParsing -TimeoutSec 3; if ($r.StatusCode -lt 500) { $up = $true; break } } catch {}
}
if (-not $up) { Fail 'เซิร์ฟเวอร์ไม่ตอบ — ดู logs\backend.log และ logs\frontend.log' }
Ok 'เซิร์ฟเวอร์ทำงานแล้ว'

# ---------------------------------------------------------------- 8. tunnel
Step '8/8' 'Cloudflare Tunnel (ร้านออนไลน์ LINE)'
$tokenFile = Join-Path $FromDir 'secrets\cloudflared-token.txt'
$shopHost = Get-EnvValue $envFile 'SHOP_PUBLIC_HOST'
if ($SkipTunnel) { Say 'ข้าม (-SkipTunnel)' }
elseif (-not (Test-Path -LiteralPath $tokenFile)) {
  if ($shopHost) { Warn "เครื่องเดิมใช้ร้านออนไลน์ ($shopHost) แต่ไม่มี token — รัน setup-cloudflare-tunnel.ps1 -Token <token จาก Cloudflare> -Hostname $shopHost" }
  else { Say 'เครื่องเดิมไม่ได้ใช้ร้านออนไลน์ (ข้าม)' }
} else {
  $token = (Get-Content -LiteralPath $tokenFile -Raw).Trim()
  $tunnelArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $SetupDir 'setup-cloudflare-tunnel.ps1'), '-Token', $token, '-InstallDir', $InstallDir)
  if ($shopHost) { $tunnelArgs += @('-Hostname', $shopHost) }
  & powershell.exe @tunnelArgs
  if ($LASTEXITCODE -ne 0) { Warn 'ติดตั้ง tunnel ไม่สำเร็จ — ดูข้อความด้านบน แล้วรัน setup-cloudflare-tunnel.ps1 เอง' }
  else { Ok 'ติดตั้ง Cloudflare Tunnel แล้ว' }
}

$offsite = "$($manifest.backupOffsiteDir)"
if ($offsite -and -not (Test-Path -LiteralPath $offsite)) {
  Warn "โฟลเดอร์สำรองนอกเครื่อง '$offsite' ไม่มีในเครื่องนี้ — ตั้งใหม่ที่ ตั้งค่า > ระบบ"
}
$ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notmatch 'vEthernet|WSL|Docker|VirtualBox|VMware|Bluetooth' } |
  Select-Object -ExpandProperty IPAddress

Write-Host ''
Write-Host '=================================================================' -ForegroundColor Green
Write-Host ' ย้ายข้อมูลเข้าเครื่องแม่ใหม่เสร็จแล้ว และตรวจนับตรงกับเครื่องเดิม' -ForegroundColor Green
foreach ($ip in $ips) { Write-Host "   เครื่องลูกใช้:   http://${ip}:3000" -ForegroundColor Green }
Write-Host '   ต่อไป: เปิดแอปที่เครื่องลูกทุกเครื่อง (ค้นหาเครื่องแม่ใหม่ให้เอง) แล้วทดลองขาย 1 บิล' -ForegroundColor Green
Write-Host '   ลบโฟลเดอร์ข้อมูลย้ายเครื่องในแฟลชไดรฟ์ทิ้งเมื่อทุกอย่างใช้ได้ (มีรหัสลับของร้าน)' -ForegroundColor Yellow
Write-Host '=================================================================' -ForegroundColor Green
try { Stop-Transcript | Out-Null } catch {}
exit 0
