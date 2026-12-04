import { Controller, Get, NotFoundException, Res } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';

export interface ClientAppInfo {
  dir: string;
  version: string;
  sha256?: string;
  size?: number;
  file: string;
  /** Android only: X*10000 + Y*100 + Z of the version. */
  versionCode?: number;
}

export const CLIENT_APP_MISSING =
  'ยังไม่มีไฟล์ติดตั้งแอปเครื่องลูกบนเครื่องแม่ — กด "อัปเดตระบบ (GitHub)" ที่หน้ามอนิเตอร์ร้าน หรือติดตั้งเครื่องแม่ด้วย Purim-POS-Server-Setup.exe จาก GitHub Releases';

export const ANDROID_APP_MISSING = 'ยังไม่มีแอป Android บนเครื่องแม่';

/**
 * Folders that may hold the newest client installer + client-version.json, in order:
 *   PURIM_CLIENT_APP_DIR             explicit override
 *   <install dir>/downloads          server installer / "อัปเดตระบบ (GitHub)" (from the GitHub Release)
 *   <install dir>/Installer/dist     local build output (Installer/build-installers.*)
 *   <install dir>/Installer/Client   installs made before v1.5
 * None of them is tracked by git: installers are GitHub Release assets.
 */
export function clientAppDirs(
  installDir: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const dirs = [
    path.join(installDir, 'downloads'),
    path.join(installDir, 'Installer', 'dist'),
    path.join(installDir, 'Installer', 'Client'),
  ];
  if (env.PURIM_CLIENT_APP_DIR) dirs.unshift(path.resolve(env.PURIM_CLIENT_APP_DIR));
  return dirs;
}

/**
 * First folder with a valid version json whose installer file exists, else null.
 * [accept] may reject a file name (it must be what the json says, only the folder part is dropped).
 */
function findApp(
  dirs: string[],
  jsonName: string,
  defaultFile: string,
  accept: (file: string, declared: string) => boolean = () => true,
): ClientAppInfo | null {
  for (const dir of dirs) {
    try {
      const raw = fs.readFileSync(path.join(dir, jsonName), 'utf8').replace(/^﻿/, '');
      const v = JSON.parse(raw) as {
        version?: string;
        versionCode?: number;
        sha256?: string;
        size?: number;
        file?: string;
      };
      const declared = v.file || defaultFile;
      const file = path.basename(declared);
      if (!v.version || !accept(file, declared) || !fs.existsSync(path.join(dir, file))) continue;
      const found: ClientAppInfo = { dir, version: v.version, sha256: v.sha256, size: v.size, file };
      if (typeof v.versionCode === 'number') found.versionCode = v.versionCode;
      return found;
    } catch {
      // missing or unreadable: try the next folder
    }
  }
  return null;
}

/** First folder with a valid client-version.json whose installer file exists, else null. */
export function findClientApp(dirs: string[]): ClientAppInfo | null {
  return findApp(dirs, 'client-version.json', 'Purim-POS-Client-Setup.exe');
}

/**
 * Same folders for the Android app: android-version.json + its .apk (published by the "android" job of
 * release.yml, copied by update-from-github.ps1). The server does not hash the APK: the app checks the sha256.
 */
export function findAndroidApp(dirs: string[]): ClientAppInfo | null {
  return findApp(
    dirs,
    'android-version.json',
    'Purim-POS-Android.apk',
    (file, declared) => file === declared && file.toLowerCase().endsWith('.apk'),
  );
}

/**
 * Newest desktop app installer kept on the server machine, for the "update app" button of
 * the client machines (desktop/app-updater.js). Public: LAN clients download it before login.
 * Files: Purim-POS-Client-Setup.exe + client-version.json { version, sha256, size, file }.
 * The Android app uses GET android (info) and GET android/file the same way (android-version.json + APK);
 * like the Windows client it is not in the tunnel allowlist (shared/src/public-exposure.ts): LAN only.
 */
@Controller('client-app')
export class ClientAppController {
  private installDir(): string {
    return path.resolve(process.env.PURIM_INSTALL_DIR || path.resolve(process.cwd(), '..'));
  }

  private info(): ClientAppInfo {
    const found = findClientApp(clientAppDirs(this.installDir()));
    if (!found) throw new NotFoundException(CLIENT_APP_MISSING);
    return found;
  }

  private androidInfo(): ClientAppInfo {
    const found = findAndroidApp(clientAppDirs(this.installDir()));
    if (!found) throw new NotFoundException(ANDROID_APP_MISSING);
    return found;
  }

  @Get('latest')
  latest() {
    const { version, sha256, size } = this.info();
    return { version, sha256, size };
  }

  @Get('download')
  download(@Res() res: any) {
    const { dir, file } = this.info();
    return res.download(path.join(dir, file), file);
  }

  @Get('android')
  android() {
    const { version, versionCode, sha256, size } = this.androidInfo();
    return { version, versionCode, sha256, size };
  }

  @Get('android/file')
  androidFile(@Res() res: any) {
    const { dir, file } = this.androidInfo();
    return res.download(path.join(dir, file), file);
  }
}
