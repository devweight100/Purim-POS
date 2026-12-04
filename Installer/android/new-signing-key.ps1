# Purim POS - create the signing key for the Android app (run ONCE, on the owner's Windows PC).
#
#   powershell -ExecutionPolicy Bypass -File Installer\android\new-signing-key.ps1
#
# Creates a keystore with a strong random password, then prints the four values that must be saved as
# GitHub Actions secrets (repository > Settings > Secrets and variables > Actions > New repository secret):
#   ANDROID_KEYSTORE_B64       the keystore file as base64
#   ANDROID_KEYSTORE_PASSWORD  keystore password
#   ANDROID_KEY_ALIAS          key alias
#   ANDROID_KEY_PASSWORD       key password
# With these secrets .github/workflows/release.yml builds a signed Purim-POS-Android.apk on every release.
# Needs keytool (comes with a JDK). Windows PowerShell 5.1 compatible. Nothing is uploaded and nothing is
# written inside the repository: the key lives only in -OutDir (default %LOCALAPPDATA%\PurimPOS\android-key, not synced by OneDrive). NEVER commit the keystore or the passwords.
param(
  # a local folder that OneDrive / cloud backup does not sync (Documents often is synced)
  [string]$OutDir = (Join-Path $env:LOCALAPPDATA 'PurimPOS\android-key'),
  [string]$Alias = 'purim-pos',
  [string]$Repo = 'devweight100/Purim-POS'
)

$ErrorActionPreference = 'Continue'   # keytool prints notes on stderr; its exit code decides
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$Utf8Bom = New-Object System.Text.UTF8Encoding($true)

function Stop-Here($text, $code = 1) {
  Write-Host ''
  Write-Host $text -ForegroundColor Red
  Write-Host ''
  Read-Host 'กด Enter เพื่อปิดหน้าต่างนี้' | Out-Null
  exit $code
}

function Find-Keytool {
  $cmd = Get-Command keytool.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $roots = @()
  if ($env:JAVA_HOME) { $roots += (Join-Path $env:JAVA_HOME 'bin\keytool.exe') }
  foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)})) {
    if (-not $base) { continue }
    foreach ($vendor in @('Eclipse Adoptium', 'Java', 'Microsoft', 'Zulu', 'Amazon Corretto', 'Android\Android Studio')) {
      $dir = Join-Path $base $vendor
      if (Test-Path -LiteralPath $dir) {
        Get-ChildItem -LiteralPath $dir -Recurse -Filter keytool.exe -ErrorAction SilentlyContinue | ForEach-Object { $roots += $_.FullName }
      }
    }
  }
  foreach ($r in $roots) { if (Test-Path -LiteralPath $r) { return $r } }
  return $null
}

# random letters + digits only (no characters that need quoting in a command line or in GitHub's secret box)
function New-RandomPassword($length = 32) {
  $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
  $out = New-Object System.Text.StringBuilder
  $buf = New-Object byte[] 1
  $limit = 256 - (256 % $alphabet.Length)   # reject values that would bias the choice
  while ($out.Length -lt $length) {
    $rng.GetBytes($buf)
    if ($buf[0] -lt $limit) { [void]$out.Append($alphabet[$buf[0] % $alphabet.Length]) }
  }
  $rng.Dispose()
  return $out.ToString()
}

Write-Host ''
Write-Host 'สร้างกุญแจเซ็นแอป Android ของ ร้านปุริม POS' -ForegroundColor Cyan
Write-Host 'ทำครั้งเดียวพอ — แอปทุกเวอร์ชันในอนาคตต้องเซ็นด้วยกุญแจเดียวกันนี้ ถ้ากุญแจหายหรือเปลี่ยน เครื่องขายจะอัปเดตต่อไม่ได้ (ต้องถอนแอปแล้วติดตั้งใหม่)'
Write-Host ''

$keytool = Find-Keytool
if (-not $keytool) {
  Stop-Here @'
ไม่พบ keytool (โปรแกรมของ Java JDK) บนเครื่องนี้
วิธีแก้: ติดตั้ง JDK ฟรี แล้วเปิดสคริปต์นี้ใหม่
  1) เปิด https://adoptium.net  เลือก Temurin 21 (JDK) สำหรับ Windows x64 ชนิด .msi
  2) ติดตั้ง โดยติ๊ก "Set JAVA_HOME variable" และ "Add to PATH"
  3) ปิดหน้าต่างนี้ แล้วรันสคริปต์ new-signing-key.ps1 อีกครั้ง
'@
}

$keystore = Join-Path $OutDir 'purim-pos-release.jks'
if (Test-Path -LiteralPath $keystore) {
  Stop-Here "มีกุญแจอยู่แล้วที่ $keystore`nสคริปต์นี้จะไม่สร้างทับ (กุญแจใหม่ทำให้เครื่องขายอัปเดตแอปต่อไม่ได้)`nถ้าต้องการใช้กุญแจเดิม ให้ใช้ค่าที่เคยบันทึกไว้ หรือย้ายโฟลเดอร์นี้ออกก่อนถ้าตั้งใจเริ่มใหม่จริง ๆ"
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$storePass = New-RandomPassword 32
$keyPass = $storePass   # PKCS12 keystores use one password for both; the GitHub secret simply repeats it

Write-Host "สร้างกุญแจที่ $keystore ..." -ForegroundColor Gray
# the password goes to keytool through an environment variable, not on the command line (visible to other programs)
$env:PURIM_KEYSTORE_PASS = $storePass
try {
  $keytoolArgs = @(
    '-genkeypair', '-keystore', $keystore, '-storetype', 'PKCS12',
    '-alias', $Alias, '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
    '-storepass:env', 'PURIM_KEYSTORE_PASS', '-keypass:env', 'PURIM_KEYSTORE_PASS',
    '-dname', 'CN=PurimPOS,O=PurimPOS,C=TH'
  )
  & $keytool @keytoolArgs 2>&1 | Out-Null
  $genExit = $LASTEXITCODE
  # prove the file opens with the password before anything is printed
  & $keytool '-list' '-keystore' $keystore '-storepass:env' 'PURIM_KEYSTORE_PASS' '-alias' $Alias 2>&1 | Out-Null
  $listExit = $LASTEXITCODE
} finally {
  Remove-Item Env:\PURIM_KEYSTORE_PASS -ErrorAction SilentlyContinue
}
if ($genExit -ne 0 -or -not (Test-Path -LiteralPath $keystore)) {
  Stop-Here "สร้างกุญแจไม่สำเร็จ (keytool รหัส $genExit) — ตรวจว่าโฟลเดอร์ปลายทางเขียนได้ แล้วลองใหม่"
}
if ($listExit -ne 0) { Stop-Here 'ตรวจกุญแจที่สร้างไม่ผ่าน — ลบโฟลเดอร์ปลายทางแล้วรันใหม่' }

$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($keystore))
$secrets = [ordered]@{
  ANDROID_KEYSTORE_B64      = $b64
  ANDROID_KEYSTORE_PASSWORD = $storePass
  ANDROID_KEY_ALIAS         = $Alias
  ANDROID_KEY_PASSWORD      = $keyPass
}

# a copy of the values next to the keystore, for the offline backup (outside the repository)
$lines = @('# Purim POS Android signing secrets - KEEP PRIVATE, never commit, never send in chat', '')
foreach ($k in $secrets.Keys) { $lines += "$k"; $lines += $secrets[$k]; $lines += '' }
[IO.File]::WriteAllText((Join-Path $OutDir 'github-secrets.txt'), ($lines -join "`r`n"), $Utf8Bom)

Write-Host ''
Write-Host 'สร้างกุญแจเรียบร้อย' -ForegroundColor Green
Write-Host ''
Write-Host '=== ขั้นตอนที่ 1: ใส่ค่าใน GitHub (ทำครั้งเดียว) ===' -ForegroundColor Cyan
Write-Host "เปิด https://github.com/$Repo/settings/secrets/actions แล้วกด New repository secret ทีละอัน"
Write-Host 'ชื่อ (Name) และค่า (Secret) ตามนี้ — ค่าอยู่ในไฟล์ github-secrets.txt ด้วย:'
foreach ($k in $secrets.Keys) {
  Write-Host ''
  Write-Host "Name:   $k" -ForegroundColor Yellow
  if ($k -eq 'ANDROID_KEYSTORE_B64') {
    Write-Host "Secret: (ข้อความยาว $($b64.Length) ตัวอักษร — คัดลอกจากไฟล์ github-secrets.txt หรือกด Enter เพื่อคัดลอกเข้าคลิปบอร์ด)"
    Read-Host '        กด Enter เพื่อคัดลอกค่านี้เข้าคลิปบอร์ด' | Out-Null
    try { Set-Clipboard -Value $b64; Write-Host '        คัดลอกแล้ว — วางลงช่อง Secret ใน GitHub (Ctrl+V)' -ForegroundColor Gray } catch { Write-Host '        คัดลอกอัตโนมัติไม่ได้ ให้เปิดไฟล์ github-secrets.txt แล้วคัดลอกเอง' -ForegroundColor Yellow }
  } else {
    Write-Host "Secret: $($secrets[$k])"
  }
}
Write-Host ''
Write-Host '=== ขั้นตอนที่ 2: เก็บสำรองไว้นอกเครื่อง (สำคัญมาก) ===' -ForegroundColor Cyan
Write-Host "คัดลอกทั้งโฟลเดอร์ $OutDir ไปเก็บในแฟลชไดรฟ์/ที่เก็บส่วนตัวอย่างน้อย 1 ที่ (offline backup) — อย่าเก็บใน OneDrive / Google Drive / โฟลเดอร์ที่ซิงก์ขึ้นคลาวด์"
Write-Host 'ไฟล์ purim-pos-release.jks + รหัสผ่านในไฟล์ github-secrets.txt ต้องมีครบ — ถ้าทำหายทั้งหมด จะออกแอปอัปเดตให้เครื่องที่ติดตั้งไว้แล้วไม่ได้'
Write-Host 'อย่าส่งไฟล์เหล่านี้ทางแชท/อีเมล และอย่า commit เข้า Git'
Write-Host 'เมื่อสำรองและใส่ใน GitHub เรียบร้อยแล้ว ควรลบ github-secrets.txt ออกจากเครื่องนี้ (เก็บเฉพาะในที่สำรอง)'
Write-Host ''
Write-Host '=== ขั้นตอนที่ 3 ===' -ForegroundColor Cyan
Write-Host 'สร้าง Release ตามปกติ (tag vX.Y.Z) — GitHub จะสร้าง Purim-POS-Android.apk ให้อัตโนมัติ และเครื่องแม่จะแจกจ่ายให้เครื่อง Android เมื่อกด "อัปเดตระบบ (GitHub)"'
Write-Host ''
Read-Host 'กด Enter เพื่อปิดหน้าต่างนี้' | Out-Null
