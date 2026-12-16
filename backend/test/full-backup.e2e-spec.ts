/**
 * Full backup + restore (docs/full-backup-restore.md) against a real PostgreSQL server.
 *
 *   PG_TOOLS=local DATABASE_URL=postgresql://postgres:postgres@localhost:5432/pos_fullbackup_test \
 *     npx jest --config ./test/jest-e2e.json full-backup
 *
 * Needs pg_dump / pg_restore / psql: local ones (PG_TOOLS=local) or inside the database container
 * (POSTGRES_CONTAINER=<name>, as CI and the shop server do), psql on this machine, and a user that may create databases.
 * SAFETY: the database name must contain "test". The suite never touches that database itself: it works on its
 * own `<name>_fullbackup` database (created fresh, dropped afterwards), so it can run next to the store-flow suite.
 * The backend runs in a temporary folder (uploads, .env, .jwt-secret, backups) so the repository is untouched.
 */
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { maintenance, maintenanceMiddleware } from '../src/server-control/maintenance';
import { mergeEnv } from '../src/server-control/full-backup.service';
import { listTar, readTarEntry } from '../src/server-control/tar-lite';

const baseUrl = process.env.DATABASE_URL || '';
const baseName = (() => { try { return new URL(baseUrl).pathname.slice(1); } catch { return ''; } })();
// PG_TOOLS=local: the runner's own pg tools; POSTGRES_CONTAINER: inside that database container (CI, like the shop)
const enabled = /test/i.test(baseName) && ((process.env.PG_TOOLS || '').toLowerCase() === 'local' || !!process.env.POSTGRES_CONTAINER);
const dbName = `${baseName}_fullbackup`;
const url = enabled ? (() => { const u = new URL(baseUrl); u.pathname = '/' + dbName; return u.toString(); })() : baseUrl;
if (enabled) process.env.DATABASE_URL = url; // read by Prisma, the restore tools and prepare-database.js
const d = enabled ? describe : describe.skip;
jest.setTimeout(240000);

const backendDir = path.resolve(__dirname, '..');
const adminUrl = (db: string) => { const u = new URL(url); u.pathname = '/' + db; return u.toString(); };
const psql = (sql: string, db = 'postgres') =>
  execSync(`psql "${adminUrl(db)}" -X -q -tA -v ON_ERROR_STOP=1 -c ${JSON.stringify(sql)}`, { encoding: 'utf8' }).trim();

d('full backup and restore (e2e)', () => {
  let app: INestApplication;
  let http: any;
  let A = '';
  let work = '';
  const origCwd = process.cwd();
  const api = (method: 'get' | 'post' | 'put', p: string, token?: string) => {
    const r = (http as any)[method]('/api' + p);
    if (token) r.set('Authorization', 'Bearer ' + token);
    return r;
  };
  const waitRestore = async () => {
    for (let i = 0; i < 240; i++) {
      const s = (await api('get', '/server-control/restore/status').expect(200)).body;
      if (s.state !== 'running') return s;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('restore did not finish');
  };

  beforeAll(async () => {
    for (const db of [dbName, `${dbName}_restore_tmp`, `${dbName}_before_restore`]) psql(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
    psql(`CREATE DATABASE "${dbName}"`);
    execSync('npx prisma migrate deploy', { cwd: backendDir, stdio: 'ignore', env: process.env });
    execSync('npx prisma db seed', { cwd: backendDir, stdio: 'ignore', env: process.env });

    work = fs.mkdtempSync(path.join(os.tmpdir(), 'purim-fullbackup-'));
    // real copies (not links): a test adds a migration that only this folder knows
    fs.cpSync(path.join(backendDir, 'prisma'), path.join(work, 'prisma'), { recursive: true });
    fs.cpSync(path.join(backendDir, 'scripts'), path.join(work, 'scripts'), { recursive: true });
    fs.symlinkSync(path.join(backendDir, 'node_modules'), path.join(work, 'node_modules'));
    fs.mkdirSync(path.join(work, 'uploads', 'products'), { recursive: true });
    fs.writeFileSync(path.join(work, 'uploads', 'logo.png'), Buffer.from('logo-v1'));
    fs.writeFileSync(path.join(work, 'uploads', 'products', 'p1.jpg'), Buffer.from('photo-v1'));
    fs.writeFileSync(path.join(work, '.env'), `DATABASE_URL="${url}"\r\nBACKUP_TIME=22:15\r\n`);
    process.env.JWT_SECRET_FILE = path.join(work, '.jwt-secret');
    process.env.LINE_ALERT_TICK_MS = '0';
    process.env.BACKUP_AUTO = 'false';
    process.chdir(work);

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    http = request(app.getHttpServer());

    const r = await api('post', '/auth/login').send({ username: 'admin', password: 'admin123' }).expect(201);
    await api('post', '/auth/change-password', r.body.access_token).send({ currentPassword: 'admin123', newPassword: 'Admin@full99', newPin: '7391' }).expect(201);
    A = (await api('post', '/auth/login').send({ username: 'admin', password: 'Admin@full99' }).expect(201)).body.access_token;
  });

  afterAll(async () => {
    await app?.close();
    process.chdir(origCwd);
    if (enabled) {
      for (const db of [dbName, `${dbName}_restore_tmp`, `${dbName}_before_restore`]) psql(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
    }
    if (work) fs.rmSync(work, { recursive: true, force: true });
  });

  const state: Record<string, any> = {};

  it('creates one file with the database, photos and settings', async () => {
    const prisma = new PrismaClient();
    await prisma.category.create({ data: { name: 'หมวดก่อนสำรอง' } });
    await prisma.$disconnect();
    const r = await api('post', '/server-control/full-backup', A).expect(201);
    expect(r.body.fileName).toMatch(/^purim-full-.*\.purimbak$/);
    state.full = r.body.fileName;
    const file = path.join(work, 'backups', state.full);
    const names = listTar(file).map((e) => e.name).sort();
    // the signing key file exists only when JWT_SECRET is not set (CI sets it)
    const key = process.env.JWT_SECRET ? [] : ['config/.jwt-secret'];
    expect(names).toEqual(['config/.env', ...key, 'database.dump', 'manifest.json', 'uploads/logo.png', 'uploads/products/p1.jpg']);
    const manifest = JSON.parse(readTarEntry(file, 'manifest.json')!.toString('utf8'));
    expect(manifest.format).toBe('purim-full-backup');
    expect(manifest.database.migrations.length).toBeGreaterThan(10);
    expect(manifest.files.find((f: any) => f.path === 'database.dump').sha256).toMatch(/^[0-9a-f]{64}$/);
    // listed with the other backups
    const list = await api('get', '/server-control/backups', A).expect(200);
    expect(list.body.map((f: any) => f.fileName)).toContain(state.full);
  });

  it('inspect shows what the file holds; a cashier may not restore', async () => {
    const r = await api('get', `/server-control/restore/inspect?file=${state.full}`, A).expect(200);
    expect(r.body.kind).toBe('full');
    expect(r.body.photoCount).toBe(2);
    expect(r.body.hasSettings).toBe(true);
    expect(r.body.newerThanProgram).toBe(false);
    const c = await api('post', '/auth/login').send({ username: 'cashier1', password: 'cashier123' }).expect(201);
    await api('post', '/server-control/restore/start', c.body.access_token).send({ fileName: state.full, password: 'cashier123' }).expect(403);
    await api('get', '/server-control/restore/inspect?file=../.env', A).expect(400);
  });

  it('downloads through a short-lived link only', async () => {
    const link = (await api('post', `/server-control/backups/${state.full}/download-link`, A).expect(201)).body.url as string;
    expect(link).toMatch(/^\/api\/server-control\/backup-download\?t=/);
    const r = await http.get(link).buffer(true).parse((res: any, cb: any) => { const b: Buffer[] = []; res.on('data', (c: Buffer) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); }).expect(200);
    expect(r.body.length).toBe(fs.statSync(path.join(work, 'backups', state.full)).size);
    await http.get(link.replace(/.$/, (ch) => (ch === 'A' ? 'B' : 'A'))).expect(400);
  });

  it('uploads a backup file in chunks', async () => {
    const src = path.join(work, 'backups', state.full);
    const data = fs.readFileSync(src);
    const start = await api('post', '/server-control/restore/upload/start', A).send({ fileName: 'ร้านเก่า.purimbak', size: data.length }).expect(201);
    const half = Math.floor(data.length / 2);
    await api('put', `/server-control/restore/upload/${start.body.uploadId}?offset=0`, A).set('Content-Type', 'application/octet-stream').send(data.subarray(0, half)).expect(200);
    await api('put', `/server-control/restore/upload/${start.body.uploadId}?offset=0`, A).set('Content-Type', 'application/octet-stream').send(data.subarray(half)).expect(400); // wrong offset
    await api('put', `/server-control/restore/upload/${start.body.uploadId}?offset=${half}`, A).set('Content-Type', 'application/octet-stream').send(data.subarray(half)).expect(200);
    const fin = await api('post', `/server-control/restore/upload/${start.body.uploadId}/finish`, A).expect(201);
    expect(fin.body.fileName).toMatch(/^uploaded-\d{8}_\d{6}-.*\.purimbak$/);
    expect(fs.readFileSync(path.join(work, 'backups', fin.body.fileName)).equals(data)).toBe(true);
    state.uploaded = fin.body.fileName;
    await api('post', '/server-control/restore/upload/start', A).send({ fileName: 'virus.exe', size: 1000 }).expect(400);
  });

  it('restores everything from the uploaded file (wrong password changes nothing)', async () => {
    // things that change after the backup
    const prisma = new PrismaClient();
    await prisma.category.deleteMany({ where: { name: 'หมวดก่อนสำรอง' } });
    await prisma.category.create({ data: { name: 'หมวดหลังสำรอง' } });
    await prisma.$disconnect();
    fs.rmSync(path.join(work, 'uploads', 'products', 'p1.jpg'));
    fs.writeFileSync(path.join(work, 'uploads', 'logo.png'), Buffer.from('logo-v2'));
    fs.writeFileSync(path.join(work, '.env'), `DATABASE_URL="${url}"\r\nBACKUP_TIME=05:00\r\nNEW_ONLY_HERE=1\r\n`);

    await api('post', '/server-control/restore/start', A).send({ fileName: state.uploaded, password: 'wrong' }).expect(400);
    expect((await api('get', '/server-control/restore/status').expect(200)).body.state).not.toBe('running');

    await api('post', '/server-control/restore/start', A).send({ fileName: state.uploaded, password: 'Admin@full99' }).expect(201);
    const s = await waitRestore();
    expect(s.message).toBe('กู้คืนข้อมูลเสร็จแล้ว');
    expect(s.state).toBe('done');
    expect(s.safetyBackup).toMatch(/-before-restore\.purimbak$/);
    expect(s.steps.find((x: any) => x.key === 'migrate').state).toBe('skipped');

    const p2 = new PrismaClient();
    const names = (await p2.category.findMany({ select: { name: true } })).map((c) => c.name);
    expect(names).toContain('หมวดก่อนสำรอง');
    expect(names).not.toContain('หมวดหลังสำรอง');
    expect(await p2.auditLog.count({ where: { action: 'DATA_RESTORE' } })).toBe(1);
    await p2.$disconnect();
    expect(fs.readFileSync(path.join(work, 'uploads', 'logo.png'), 'utf8')).toBe('logo-v1');
    expect(fs.readFileSync(path.join(work, 'uploads', 'products', 'p1.jpg'), 'utf8')).toBe('photo-v1');
    expect(fs.readFileSync(path.join(work, 'uploads-before-restore', 'logo.png'), 'utf8')).toBe('logo-v2');
    const env = fs.readFileSync(path.join(work, '.env'), 'utf8');
    expect(env).toContain('BACKUP_TIME=22:15');
    expect(env).toContain('NEW_ONLY_HERE=1');
    expect(env).toContain(`DATABASE_URL="${url}"`);
    // the database that was live before is kept
    expect(psql(`SELECT count(*) FROM pg_database WHERE datname = '${dbName}_before_restore'`)).toBe('1');
    expect(psql(`SELECT count(*) FROM categories WHERE name = 'หมวดหลังสำรอง'`, `${dbName}_before_restore`)).toBe('1');
    // the app keeps working on the restored database (and the safety backup is listed)
    const list = await api('get', '/server-control/backups', A).expect(200);
    expect(list.body.map((f: any) => f.fileName)).toContain(s.safetyBackup);
  });

  it('restores a database-only daily backup (photos untouched)', async () => {
    const b = await api('post', '/server-control/backup', A).expect(201);
    expect(b.body.fileName).toMatch(/\.dump$/);
    expect(b.body.verify.ok).toBe(true);
    const prisma = new PrismaClient();
    await prisma.category.create({ data: { name: 'หมวดหลังสำรองรอบสอง' } });
    await prisma.$disconnect();
    fs.writeFileSync(path.join(work, 'uploads', 'new.png'), Buffer.from('x'));
    await api('post', '/server-control/restore/start', A).send({ fileName: b.body.fileName, password: 'Admin@full99' }).expect(201);
    const s = await waitRestore();
    expect(s.state).toBe('done');
    expect(s.steps.find((x: any) => x.key === 'files').state).toBe('skipped');
    const p2 = new PrismaClient();
    expect(await p2.category.count({ where: { name: 'หมวดหลังสำรองรอบสอง' } })).toBe(0);
    await p2.$disconnect();
    expect(fs.existsSync(path.join(work, 'uploads', 'new.png'))).toBe(true);
  });

  it('refuses a backup made by a newer program and keeps the data', async () => {
    const prisma = new PrismaClient();
    await prisma.$executeRawUnsafe(
      `INSERT INTO _prisma_migrations (id, checksum, migration_name, finished_at, applied_steps_count) VALUES ('future', 'x', '29991231000000_from_the_future', now(), 1)`,
    );
    const r = await api('post', '/server-control/full-backup', A).expect(201);
    await prisma.$executeRawUnsafe(`DELETE FROM _prisma_migrations WHERE id = 'future'`);
    await prisma.category.create({ data: { name: 'หมวดต้องอยู่' } });
    await prisma.$disconnect();
    expect((await api('get', `/server-control/restore/inspect?file=${r.body.fileName}`, A).expect(200)).body.newerThanProgram).toBe(true);
    const res = await api('post', '/server-control/restore/start', A).send({ fileName: r.body.fileName, password: 'Admin@full99' }).expect(400);
    expect(res.body.message).toContain('เวอร์ชันใหม่กว่า');
    const p2 = new PrismaClient();
    expect(await p2.category.count({ where: { name: 'หมวดต้องอยู่' } })).toBe(1);
    await p2.$disconnect();
  });

  it('an older backup is brought up to this program\'s database version', async () => {
    const r = await api('post', '/server-control/full-backup', A).expect(201);
    // the program gets a newer migration after the backup was made
    const mig = path.join(work, 'prisma', 'migrations', '29990101000000_restore_probe');
    fs.mkdirSync(mig);
    fs.writeFileSync(path.join(mig, 'migration.sql'), 'CREATE TABLE "zz_restore_probe" ("id" INTEGER PRIMARY KEY);\n');
    try {
      await api('post', '/server-control/restore/start', A).send({ fileName: r.body.fileName, password: 'Admin@full99' }).expect(201);
      const s = await waitRestore();
      expect(s.state).toBe('done');
      expect(s.steps.find((x: any) => x.key === 'migrate').state).toBe('done');
      expect(psql(`SELECT count(*) FROM zz_restore_probe`, dbName)).toBe('0');
      expect(psql(`SELECT count(*) FROM _prisma_migrations WHERE migration_name = '29990101000000_restore_probe'`, dbName)).toBe('1');
    } finally {
      fs.rmSync(mig, { recursive: true, force: true });
      psql(`DROP TABLE IF EXISTS zz_restore_probe`, dbName);
      psql(`DELETE FROM _prisma_migrations WHERE migration_name = '29990101000000_restore_probe'`, dbName);
    }
  });

  it('keeps only the newest 5 full backups; a damaged file fails before anything stops', async () => {
    const fulls = fs.readdirSync(path.join(work, 'backups')).filter((f) => /^purim-full-.*\.purimbak$/.test(f));
    expect(fulls.length).toBe(5); // 6 were made by now (3 by hand, 3 before restores): the oldest is gone
    const fresh = await api('post', '/server-control/full-backup', A).expect(201);
    const src = path.join(work, 'backups', fresh.body.fileName);
    const data = fs.readFileSync(src);
    data[700] = data[700] ^ 0xff; // inside database.dump
    const start = await api('post', '/server-control/restore/upload/start', A).send({ fileName: 'bad.purimbak', size: data.length }).expect(201);
    await api('put', `/server-control/restore/upload/${start.body.uploadId}?offset=0`, A).set('Content-Type', 'application/octet-stream').send(data).expect(200);
    const fin = await api('post', `/server-control/restore/upload/${start.body.uploadId}/finish`, A).expect(201);
    await api('post', '/server-control/restore/start', A).send({ fileName: fin.body.fileName, password: 'Admin@full99' }).expect(201);
    const s = await waitRestore();
    expect(s.state).toBe('failed');
    expect(s.message).toContain('ข้อมูลเดิมยังอยู่ครบ');
    expect(s.steps.find((x: any) => x.key === 'check').state).toBe('failed');
    expect(s.steps.find((x: any) => x.key === 'safety').state).toBe('pending');
    await api('get', '/server-control/backups', A).expect(200); // not stuck in maintenance
  });
});

describe('maintenance mode and settings merge', () => {
  const run = (url: string) => {
    let code = 0;
    let passed = false;
    const res: any = { status: (c: number) => { code = c; return res; }, json: () => res };
    maintenanceMiddleware({ originalUrl: url }, res, () => { passed = true; });
    return passed ? 'next' : code;
  };
  it('answers 503 for the API while a restore runs, except the restore status', () => {
    expect(run('/api/orders')).toBe('next');
    maintenance.start('test');
    try {
      expect(run('/api/orders')).toBe(503);
      expect(run('/api/auth/login')).toBe(503);
      expect(run('/api/server-control/restore/status')).toBe('next');
      expect(run('/uploads/a.png')).toBe('next');
    } finally {
      maintenance.stop();
    }
  });
  it('keeps this machine\'s database address and port, takes the shop settings', () => {
    const merged = mergeEnv('DATABASE_URL="new"\r\nPORT=3001\r\nKEEP=1\r\n', 'DATABASE_URL="old"\nPORT=9999\nSHOP_PUBLIC_HOST=shop.example.com\nKEEP=2\n');
    expect(merged).toBe('DATABASE_URL="new"\r\nPORT=3001\r\nKEEP=2\r\nSHOP_PUBLIC_HOST=shop.example.com\r\n');
  });
});
