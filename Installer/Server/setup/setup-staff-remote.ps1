<#
  Purim POS - use the whole program from outside the shop through Cloudflare Access (no VPN).
  Run as Administrator on the server PC, AFTER the online-shop tunnel works (setup-cloudflare-tunnel.ps1).

    setup-staff-remote.ps1 -Hostname pos.example.com -TeamDomain myteam -Aud <Application Audience (AUD) tag> [-AllowedEmails "a@x.com,b@y.com"]
    setup-staff-remote.ps1 -Check          (after restarting the server: self-check only)
    setup-staff-remote.ps1 -Uninstall      (turn remote access off)

  In the Cloudflare Zero Trust dashboard (see the Thai guide) the same tunnel gets a SECOND public hostname,
  pos.<domain> -> http://localhost:3090 (the backend's staff gateway), and a self-hosted Access application for
  that hostname (policy: Allow, the staff e-mails; login method: One-time PIN). This script:
    1. writes STAFF_REMOTE_HOST / CF_ACCESS_TEAM_DOMAIN / CF_ACCESS_AUD / CF_ACCESS_ALLOWED_EMAILS to backend\.env
       (purim-server.js passes them to the web server too)
    2. checks that Cloudflare's key list for the team can be downloaded
    3. after the restart (-Check): the staff gateway refuses requests without an Access login (403), serves only
       the staff host name, the web server refuses the staff host without a login too, and the shop port still
       refuses the back office (404)
  Every layer verifies the Access login itself (docs/staff-remote-access.md). Guide (Thai):
  Installer\Server\คู่มือใช้งานโปรแกรมจากนอกร้าน (Cloudflare Access).txt
#>
param(
  [string]$Hostname = '',
  [string]$TeamDomain = '',
  [string]$Aud = '',
  [string]$AllowedEmails = '',
  [switch]$Check,
  [switch]$Uninstall,
  [string]$InstallDir = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Say($m) { Write-Host "  $m" }
function Ok($m) { Write-Host "  [OK] $m" -ForegroundColor Green }
function Warn($m) { Write-Host "  [!] $m" -ForegroundColor Yellow }
function Fail($m) { Write-Host "  [X] $m" -ForegroundColor Red; exit 1 }

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Fail 'กรุณาเปิด PowerShell แบบ Run as administrator' }

if (-not $InstallDir) { $InstallDir = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path }
$EnvFile = Join-Path $InstallDir 'backend\.env'
$StaffPort = 3090
$ShopPort = 3080
$WebPort = 3000

function Get-EnvLine([string]$Key) {
  if (-not (Test-Path $EnvFile)) { return '' }
  $line = Get-Content -LiteralPath $EnvFile -Encoding UTF8 | Where-Object { $_ -match "^\s*$Key\s*=" } | Select-Object -First 1
  if (-not $line) { return '' }
  return ($line -replace "^\s*$Key\s*=\s*", '').Trim().Trim('"')
}

function Set-EnvLine([string]$Key, [string]$Value) {
  $lines = @()
  if (Test-Path $EnvFile) { $lines = @(Get-Content -LiteralPath $EnvFile -Encoding UTF8 | Where-Object { $_ -notmatch "^\s*$Key\s*=" }) }
  if ($Value) { $lines += "$Key=$Value" }
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [IO.File]::WriteAllText($EnvFile, (($lines -join "`r`n") + "`r`n"), $utf8)
}

# HTTP status of a GET with a chosen Host header (Invoke-WebRequest cannot set Host in Windows PowerShell 5.1)
function Get-Code([string]$Url, [string]$HostName, [hashtable]$Extra) {
  try {
    $req = [System.Net.HttpWebRequest]::Create($Url)
    $req.Method = 'GET'
    $req.Timeout = 8000
    $req.AllowAutoRedirect = $false
    if ($HostName) { $req.Host = $HostName }
    if ($Extra) { foreach ($k in $Extra.Keys) { $req.Headers.Add($k, $Extra[$k]) } }
    $resp = $req.GetResponse()
    $code = [int]$resp.StatusCode
    $resp.Close()
    return $code
  } catch {
    # PowerShell wraps the WebException of a .NET method call: find it
    $ex = $_.Exception
    while ($ex -and -not ($ex -is [System.Net.WebException])) { $ex = $ex.InnerException }
    if ($ex -and $ex.Response) { $code = [int]$ex.Response.StatusCode; $ex.Response.Close(); return $code }
    return 0
  }
}

function Normalize-Team([string]$Raw) {
  $s = $Raw.Trim().ToLower() -replace '^https://', '' -replace '/+$', ''
  if ($s -match '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$') { $s = "$s.cloudflareaccess.com" }
  if ($s -notmatch '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$') { return '' }
  return $s
}

function Invoke-SelfCheck {
  $hostName = Get-EnvLine 'STAFF_REMOTE_HOST'
  $shopHost = Get-EnvLine 'SHOP_PUBLIC_HOST'
  if (-not $hostName) { Warn 'ยังไม่ได้ตั้งค่า STAFF_REMOTE_HOST (ระบบเข้าจากนอกร้านปิดอยู่)'; return }
  Write-Host ''
  Say "ตรวจระบบ (ชื่อเว็บพนักงาน: $hostName)"
  $code = Get-Code "http://127.0.0.1:$StaffPort/login" $hostName $null
  if ($code -eq 403) { Ok "พอร์ต $StaffPort ไม่ให้เข้าถ้ายังไม่ยืนยันอีเมล (403)" }
  elseif ($code -eq 0) { Warn "พอร์ต $StaffPort ยังไม่ตอบ: กดรีสตาร์ทในโปรแกรม Purim POS Server แล้วรัน  -Check  อีกครั้ง" }
  else { Fail "พอร์ต $StaffPort ตอบ $code ทั้งที่ไม่มีการยืนยันอีเมล (ต้องเป็น 403) — อย่าเพิ่มชื่อเว็บใน Cloudflare จนกว่าจะแก้" }
  if ($code -ne 0) {
    $other = Get-Code "http://127.0.0.1:$StaffPort/login" 'not-the-staff-host.invalid' $null
    if ($other -eq 404) { Ok "พอร์ต $StaffPort ตอบเฉพาะชื่อ $hostName" } else { Fail "พอร์ต $StaffPort ตอบชื่อเว็บอื่น ($other)" }
  }
  $web = Get-Code "http://127.0.0.1:$WebPort/login" $hostName @{ 'cf-ray' = 'selfcheck' }
  if ($web -eq 403) { Ok "หน้าเว็บ (พอร์ต $WebPort) ก็ตรวจการยืนยันอีเมลเองด้วย (403)" }
  elseif ($web -ne 0) { Fail "พอร์ต $WebPort เปิดให้ $hostName ได้โดยไม่ยืนยันอีเมล ($web) — ตรวจว่ารีสตาร์ทเซิร์ฟเวอร์แล้ว" }
  foreach ($p in @('/login', '/pos', '/api/products')) {
    $c = Get-Code "http://127.0.0.1:$ShopPort$p" $hostName $null
    if ($c -eq 404 -or $c -eq 0) { Ok "พอร์ตร้านออนไลน์ $ShopPort ยังปิดหน้า $p (404)" } else { Fail "พอร์ต $ShopPort เปิด $p ได้ ($c) — ต้องไม่ได้!" }
  }
  if ($shopHost) {
    $c = Get-Code "http://127.0.0.1:$ShopPort/shop" $shopHost $null
    if ($c -eq 200) { Ok "ร้านออนไลน์ ($shopHost) ยังเปิดได้ตามเดิม" } else { Warn "ร้านออนไลน์ตอบ $c (ตรวจหน้าร้านด้วยมือถืออีกครั้ง)" }
  }
}

if ($Uninstall) {
  foreach ($k in @('STAFF_REMOTE_HOST', 'CF_ACCESS_TEAM_DOMAIN', 'CF_ACCESS_AUD', 'CF_ACCESS_ALLOWED_EMAILS')) { Set-EnvLine $k '' }
  Ok 'ปิดการเข้าใช้งานจากนอกร้านใน backend\.env แล้ว'
  Say 'ต่อไป: 1) กดรีสตาร์ทในโปรแกรม Purim POS Server  2) ใน Zero Trust ลบ public hostname pos.<โดเมน> และ Access application'
  exit 0
}

Write-Host ''
Write-Host '== Purim POS : ใช้งานโปรแกรมจากนอกร้าน (Cloudflare Access) ==' -ForegroundColor Cyan

if ($Check) { Invoke-SelfCheck; exit 0 }

if (-not $Hostname) { Fail 'ต้องใส่ -Hostname เช่น pos.purimshop.com' }
if (-not $TeamDomain) { Fail 'ต้องใส่ -TeamDomain (ชื่อทีม Zero Trust เช่น purimshop หรือ purimshop.cloudflareaccess.com)' }
if (-not $Aud) { Fail 'ต้องใส่ -Aud (Application Audience (AUD) Tag ของ Access application)' }
$Hostname = $Hostname.Trim().ToLower() -replace '^https?://', '' -replace '/.*$', ''
if ($Hostname -notmatch '^[a-z0-9.-]+\.[a-z]{2,}$') { Fail 'Hostname ไม่ถูกต้อง ตัวอย่าง: pos.purimshop.com (ไม่ต้องมี https://)' }
$shopHosts = @((Get-EnvLine 'SHOP_PUBLIC_HOST').ToLower().Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($shopHosts -contains $Hostname) { Fail "ชื่อ $Hostname เป็นชื่อร้านออนไลน์อยู่แล้ว ต้องใช้ชื่อแยก เช่น pos.<โดเมน>" }
$team = Normalize-Team $TeamDomain
if (-not $team) { Fail 'TeamDomain ไม่ถูกต้อง ตัวอย่าง: purimshop หรือ purimshop.cloudflareaccess.com' }
$Aud = $Aud.Trim().ToLower()
if ($Aud -notmatch '^[a-z0-9]{16,128}$') { Fail 'AUD ไม่ถูกต้อง (เป็นตัวอักษร/ตัวเลขยาว ๆ บรรทัดเดียว คัดลอกจากหน้า Access application > Overview)' }
$emails = @($AllowedEmails.ToLower().Split(',;'.ToCharArray()) | ForEach-Object { $_.Trim() } | Where-Object { $_ })
foreach ($e in $emails) { if ($e -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$') { Fail "อีเมลไม่ถูกต้อง: $e" } }

# 1. Cloudflare's key list for the team (the server must reach it to check logins)
try {
  $certs = Invoke-RestMethod "https://$team/cdn-cgi/access/certs" -TimeoutSec 10
  if ($certs.keys -and $certs.keys.Count -gt 0) { Ok "ดาวน์โหลดกุญแจตรวจลายเซ็นของทีม $team ได้ ($($certs.keys.Count) ชุด)" }
  else { Fail "ทีม $team ไม่มีกุญแจ (ชื่อทีมผิด?) ดูชื่อทีมที่ Zero Trust > Settings > Custom Pages / Team domain" }
} catch { Fail "ติดต่อ https://$team ไม่ได้: ชื่อทีมผิด หรือเครื่องแม่ไม่มีอินเทอร์เน็ต" }

$svc = Get-Service -Name 'Cloudflared' -ErrorAction SilentlyContinue
if ($svc -and $svc.Status -eq 'Running') { Ok 'service Cloudflared ทำงานอยู่' } else { Warn 'ไม่พบ service Cloudflared ที่ทำงานอยู่: ติดตั้ง tunnel ก่อน (setup-cloudflare-tunnel.ps1 ในคู่มือร้านออนไลน์)' }

# 2. settings for the backend and the web server (purim-server.js copies them)
Set-EnvLine 'STAFF_REMOTE_HOST' $Hostname
Set-EnvLine 'CF_ACCESS_TEAM_DOMAIN' $team
Set-EnvLine 'CF_ACCESS_AUD' $Aud
Set-EnvLine 'CF_ACCESS_ALLOWED_EMAILS' ($emails -join ',')
Ok "บันทึก STAFF_REMOTE_HOST=$Hostname, CF_ACCESS_TEAM_DOMAIN=$team, CF_ACCESS_AUD=(ซ่อน) ใน backend\.env"
if ($emails.Count) { Ok "อนุญาตเฉพาะอีเมล: $($emails -join ', ') (เพิ่ม/ลบในหน้า Access policy ด้วย)" } else { Say 'ไม่ได้จำกัดอีเมลในโปรแกรม: ใช้รายชื่ออีเมลใน Access policy ของ Cloudflare' }

Write-Host ''
Say 'ต่อไป:'
Say '  1) เปิดโปรแกรม Purim POS Server แล้วกด "รีสตาร์ท" 1 ครั้ง'
Say "  2) รันสคริปต์นี้อีกครั้งด้วย  -Check  (ต้องขึ้น [OK] ทุกข้อ)"
Say "  3) ใน Zero Trust > Tunnels > Public Hostname: $Hostname -> HTTP localhost:$StaffPort"
Say "  4) ใช้เน็ตมือถือ (ปิด Wi-Fi) เปิด https://$Hostname  ต้องถามอีเมลก่อน แล้วจึงเห็นหน้าเข้าสู่ระบบ"
