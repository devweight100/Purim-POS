import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NotFoundException } from '@nestjs/common';
import {
  ANDROID_APP_MISSING,
  CLIENT_APP_MISSING,
  ClientAppController,
  clientAppDirs,
  findAndroidApp,
  findClientApp,
} from './client-app.controller';

describe('client app downloads (served to cashier machines)', () => {
  let root: string;
  const put = (dir: string, version: string, withExe = true) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'client-version.json'),
      '﻿' +
        JSON.stringify({ version, file: 'Purim-POS-Client-Setup.exe', size: 3, sha256: 'ab' }),
    );
    if (withExe) fs.writeFileSync(path.join(dir, 'Purim-POS-Client-Setup.exe'), 'exe');
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'purim-client-app-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    delete process.env.PURIM_INSTALL_DIR;
  });

  it('looks in downloads/, then Installer/dist, then the pre-1.5 Installer/Client', () => {
    expect(clientAppDirs(root, {})).toEqual([
      path.join(root, 'downloads'),
      path.join(root, 'Installer', 'dist'),
      path.join(root, 'Installer', 'Client'),
    ]);
    expect(clientAppDirs(root, { PURIM_CLIENT_APP_DIR: '/x/y' })[0]).toBe(path.resolve('/x/y'));
  });

  it('prefers the release download over older locations and skips a json without its exe', () => {
    put(path.join(root, 'Installer', 'Client'), '1.4.2');
    put(path.join(root, 'downloads'), '1.5.0', false);
    expect(findClientApp(clientAppDirs(root, {}))?.version).toBe('1.4.2');
    put(path.join(root, 'downloads'), '1.5.0');
    const found = findClientApp(clientAppDirs(root, {}));
    expect(found).toMatchObject({
      dir: path.join(root, 'downloads'),
      version: '1.5.0',
      file: 'Purim-POS-Client-Setup.exe',
      size: 3,
    });
  });

  it('answers 404 with a Thai explanation when the server has no client installer', () => {
    process.env.PURIM_INSTALL_DIR = root;
    const c = new ClientAppController();
    expect(() => c.latest()).toThrow(NotFoundException);
    expect(() => c.latest()).toThrow(CLIENT_APP_MISSING);
    put(path.join(root, 'downloads'), '1.5.0');
    expect(c.latest()).toEqual({ version: '1.5.0', sha256: 'ab', size: 3 });
  });

  describe('Android app (same folders as the Windows client)', () => {
    const putAndroid = (
      dir: string,
      version: string,
      opts: { apk?: boolean; sha256?: string; versionCode?: number } = {},
    ) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'android-version.json'),
        JSON.stringify({
          version,
          versionCode: opts.versionCode ?? 10520,
          sha256: opts.sha256 ?? 'cd',
          size: 4,
          file: 'Purim-POS-Android.apk',
        }),
      );
      if (opts.apk !== false) fs.writeFileSync(path.join(dir, 'Purim-POS-Android.apk'), 'apk!');
    };

    it('finds android-version.json next to its APK', () => {
      putAndroid(path.join(root, 'downloads'), '1.5.20');
      expect(findAndroidApp(clientAppDirs(root, {}))).toMatchObject({
        dir: path.join(root, 'downloads'),
        version: '1.5.20',
        versionCode: 10520,
        sha256: 'cd',
        size: 4,
        file: 'Purim-POS-Android.apk',
      });
    });

    it('is null when nothing is published, or the json has no APK next to it', () => {
      expect(findAndroidApp(clientAppDirs(root, {}))).toBeNull();
      putAndroid(path.join(root, 'downloads'), '1.5.20', { apk: false });
      expect(findAndroidApp(clientAppDirs(root, {}))).toBeNull();
      // a Windows-only release must not look like an Android one
      put(path.join(root, 'downloads'), '1.5.20');
      expect(findAndroidApp(clientAppDirs(root, {}))).toBeNull();
    });

    it('does not hash the APK: a sha256 that differs from the file is passed on for the app to reject', () => {
      putAndroid(path.join(root, 'downloads'), '1.5.20', { sha256: 'not-the-real-hash' });
      expect(findAndroidApp(clientAppDirs(root, {}))?.sha256).toBe('not-the-real-hash');
    });

    it('ignores a file name that points outside the folder or is not an APK', () => {
      const dir = path.join(root, 'downloads');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(root, 'secret.apk'), 'x');
      fs.writeFileSync(
        path.join(dir, 'android-version.json'),
        JSON.stringify({ version: '1.5.20', file: '../secret.apk' }),
      );
      expect(findAndroidApp(clientAppDirs(root, {}))).toBeNull();
      fs.writeFileSync(path.join(dir, 'x.exe'), 'x');
      fs.writeFileSync(
        path.join(dir, 'android-version.json'),
        JSON.stringify({ version: '1.5.20', file: 'x.exe' }),
      );
      expect(findAndroidApp(clientAppDirs(root, {}))).toBeNull();
    });

    it('controller: 404 with the Thai message when missing, info JSON when present', () => {
      process.env.PURIM_INSTALL_DIR = root;
      const c = new ClientAppController();
      expect(() => c.android()).toThrow(NotFoundException);
      expect(() => c.android()).toThrow('ยังไม่มีแอป Android บนเครื่องแม่');
      expect(ANDROID_APP_MISSING).toBe('ยังไม่มีแอป Android บนเครื่องแม่');
      putAndroid(path.join(root, 'downloads'), '1.5.20');
      expect(c.android()).toEqual({
        version: '1.5.20',
        versionCode: 10520,
        sha256: 'cd',
        size: 4,
      });
    });

    it('controller: the file endpoint sends the APK, 404 when missing', () => {
      process.env.PURIM_INSTALL_DIR = root;
      const c = new ClientAppController();
      const res = { download: jest.fn() };
      expect(() => c.androidFile(res)).toThrow(NotFoundException);
      putAndroid(path.join(root, 'downloads'), '1.5.20');
      c.androidFile(res);
      expect(res.download).toHaveBeenCalledWith(
        path.join(root, 'downloads', 'Purim-POS-Android.apk'),
        'Purim-POS-Android.apk',
      );
    });
  });
});
