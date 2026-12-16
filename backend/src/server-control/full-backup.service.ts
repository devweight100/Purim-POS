import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { spawn } from 'child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { getJwtSecret } from '../auth/jwt-secret';
import { loginThrottle } from '../auth/login-throttle';
import { ServerControlService } from './server-control.service';
import { maintenance } from './maintenance';
import { ident, literal, psqlAdmin, pgTarget, runPg } from './pg-tools';
import { TarWriter, extractTar, readTarEntry } from './tar-lite';

/**
 * Full backup ("สำรองข้อมูลทั้งหมด") and restore ("กู้คืนข้อมูล"), docs/full-backup-restore.md.
 *
 * A full backup is one file `purim-full-<db>-<time>.purimbak` (a tar) in backend/backups holding:
 *   database.dump      pg_dump -Fc of the whole database (every table, sequence, migration history)
 *   uploads/...        product photos, logos, QR images, slips (backend/uploads)
 *   config/.env        backend settings (shop host names, remote access, backup options)
 *   config/.jwt-secret signing key (logins and online-shop sessions stay valid on a new server)
 *   manifest.json      format, time, app version, migrations, row counts and SHA-256 of every entry
 *
 * Restore accepts a .purimbak (everything) or a daily .dump (database only, photos and settings untouched).
 * It never overwrites the live database in place: the backup is restored into a new database first, checked,
 * then swapped in by renaming; the previous database stays as `<db>_before_restore` and a full backup of the
 * state before the restore is taken first, so a restore can always be undone.
 */

export const FULL_BACKUP_FORMAT = 'purim-full-backup';
export const FULL_BACKUP_EXT = '.purimbak';
const CHUNK_BYTES = 8 * 1024 * 1024; // below Next.js proxyClientMaxBodySize (10 MB): the browser sends chunks
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024 * 1024;
const TICKET_TTL_MS = 5 * 60 * 1000;
/** .env keys that describe THIS machine and are never taken from a backup. */
const MACHINE_ENV_KEYS = new Set([
  'DATABASE_URL', 'PORT', 'POS_PORT', 'POSTGRES_CONTAINER', 'PURIM_INSTALL_DIR', 'NODE_ENV', 'PG_TOOLS',
  'JWT_SECRET_FILE', 'FRONTEND_INTERNAL_URL', 'TZ',
]);

export interface FullBackupManifest {
  format: string;
  formatVersion: number;
  createdAt: string;
  reason: string;
  appVersion: string | null;
  database: { name: string; migrations: string[] };
  counts: Record<string, number>;
  lastSaleAt: string | null;
  files: { path: string; size: number; sha256: string }[];
}

export interface RestoreStep {
  key: string;
  label: string;
  state: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  message?: string;
}

export interface RestoreStatus {
  state: 'idle' | 'running' | 'done' | 'failed';
  fileName: string | null;
  kind: 'full' | 'database' | null;
  startedAt: string | null;
  finishedAt: string | null;
  message: string;
  steps: RestoreStep[];
  safetyBackup: string | null;
  previousDatabase: string | null;
  restarting: boolean;
  requestedBy: string | null;
}

const STEP_LABELS: [string, string][] = [
  ['check', 'ตรวจไฟล์สำรอง'],
  ['lock', 'หยุดรับรายการใหม่ชั่วคราว'],
  ['safety', 'สำรองข้อมูลปัจจุบันไว้ก่อน'],
  ['database', 'กู้คืนฐานข้อมูล'],
  ['swap', 'สลับมาใช้ฐานข้อมูลที่กู้คืน'],
  ['migrate', 'ปรับฐานข้อมูลให้ตรงกับโปรแกรมเวอร์ชันนี้'],
  ['files', 'กู้คืนรูปสินค้าและการตั้งค่า'],
  ['finish', 'เริ่มระบบใหม่'],
];

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Backup / uploaded file names this feature may read (no folders, nothing else in backend/backups). */
export function isRestorableName(name: string): boolean {
  return (
    path.basename(name) === name &&
    (/^purim-full-[\w.-]+\.purimbak$/.test(name) || /^backup-[\w.-]+\.dump$/.test(name) || /^uploaded-[\w.-]+\.(purimbak|dump)$/.test(name))
  );
}

function parseEnv(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const r = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (r) m.set(r[1], r[2]);
  }
  return m;
}

/** Settings from a backup's .env merged into this machine's .env (machine keys stay as they are). */
export function mergeEnv(current: string, fromBackup: string): string {
  const incoming = parseEnv(fromBackup);
  const lines = current.split(/\r?\n/);
  const seen = new Set<string>();
  const out = lines.map((line) => {
    const r = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (!r) return line;
    seen.add(r[1]);
    if (MACHINE_ENV_KEYS.has(r[1]) || !incoming.has(r[1])) return line;
    return `${r[1]}=${incoming.get(r[1])}`;
  });
  while (out.length && out[out.length - 1] === '') out.pop();
  for (const [k, v] of incoming) if (!seen.has(k) && !MACHINE_ENV_KEYS.has(k)) out.push(`${k}=${v}`);
  return out.join('\r\n') + '\r\n';
}

@Injectable()
export class FullBackupService {
  private readonly logger = new Logger('FullBackup');
  private creating = false;
  private status: RestoreStatus = this.emptyStatus();
  private uploads = new Map<string, { file: string; size: number; received: number; name: string; ext: string; at: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly backups: ServerControlService,
  ) {
    const saved = this.readSavedStatus();
    if (saved) {
      // a restore that was running when the server stopped did not finish
      if (saved.state === 'running' && !saved.restarting) {
        saved.state = 'failed';
        saved.message = 'การกู้คืนถูกขัดจังหวะ (เซิร์ฟเวอร์หยุดระหว่างทำงาน) — ข้อมูลเดิมยังอยู่ ตรวจสอบแล้วลองใหม่';
      }
      if (saved.state === 'running' && saved.restarting) {
        saved.state = 'done';
        saved.restarting = false;
        saved.finishedAt = new Date().toISOString();
        saved.message = 'กู้คืนข้อมูลเสร็จแล้ว';
        const fin = saved.steps.find((s) => s.key === 'finish');
        if (fin) fin.state = 'done';
      }
      this.status = saved;
      this.saveStatus();
    }
  }

  private emptyStatus(): RestoreStatus {
    return {
      state: 'idle',
      fileName: null,
      kind: null,
      startedAt: null,
      finishedAt: null,
      message: '',
      steps: [],
      safetyBackup: null,
      previousDatabase: null,
      restarting: false,
      requestedBy: null,
    };
  }

  // ───────────────────────────── paths ─────────────────────────────
  private dir() {
    return this.backups.getBackupsDir();
  }
  /** Folder the backend runs in (uploads, .env and .jwt-secret are read from here, as main.ts / jwt-secret.ts do). */
  private cwd() {
    return process.cwd();
  }
  private backendDir() {
    const cwd = process.cwd();
    return fs.existsSync(path.join(cwd, 'backend', 'prisma')) ? path.join(cwd, 'backend') : cwd;
  }
  private uploadsDir() {
    return path.join(this.cwd(), 'uploads');
  }
  private jwtSecretFile() {
    return process.env.JWT_SECRET_FILE || path.join(this.cwd(), '.jwt-secret');
  }
  private envFile() {
    return path.join(this.cwd(), '.env');
  }
  private statusFile() {
    return path.join(this.dir(), '.restore-status.json');
  }
  filePath(name: string): string {
    if (!isRestorableName(name)) throw new BadRequestException('ชื่อไฟล์สำรองไม่ถูกต้อง');
    const full = path.join(this.dir(), name);
    if (!fs.existsSync(full)) throw new NotFoundException('ไม่พบไฟล์สำรองข้อมูล');
    return full;
  }

  private readSavedStatus(): RestoreStatus | null {
    try {
      return JSON.parse(fs.readFileSync(this.statusFile(), 'utf8'));
    } catch {
      return null;
    }
  }
  private saveStatus() {
    try {
      fs.writeFileSync(this.statusFile(), JSON.stringify(this.status, null, 2));
    } catch (e) {
      this.logger.warn(`Cannot write restore status: ${e instanceof Error ? e.message : e}`);
    }
  }

  // ───────────────────────────── information ─────────────────────────────
  private appVersion(): string | null {
    for (const f of [path.join(process.env.PURIM_INSTALL_DIR || path.resolve(this.backendDir(), '..'), 'VERSION.json')]) {
      try {
        const v = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));
        if (v?.version) return String(v.version);
      } catch {
        /* not an installed copy */
      }
    }
    return null;
  }

  /** Migrations this program knows (backend/prisma/migrations). */
  localMigrations(): string[] {
    try {
      return fs
        .readdirSync(path.join(this.backendDir(), 'prisma', 'migrations'), { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();
    } catch {
      return [];
    }
  }

  private async dbMigrations(db: string): Promise<string[]> {
    const r = await psqlAdmin(
      [`SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1`],
      db,
    );
    if (r.code !== 0) throw new Error(`อ่านประวัติฐานข้อมูลไม่ได้: ${r.stderr.trim().slice(0, 300)}`);
    return r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }

  private async counts(): Promise<{ counts: Record<string, number>; lastSaleAt: string | null }> {
    const [products, orders, customers, suppliers, purchaseOrders, users] = await Promise.all([
      this.prisma.product.count(),
      this.prisma.order.count(),
      this.prisma.customer.count(),
      this.prisma.supplier.count(),
      this.prisma.purchaseOrder.count(),
      this.prisma.user.count(),
    ]);
    const last = await this.prisma.order.findFirst({ orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
    return {
      counts: { products, orders, customers, suppliers, purchaseOrders, users },
      lastSaleAt: last?.createdAt ? last.createdAt.toISOString() : null,
    };
  }

  // ───────────────────────────── full backup ─────────────────────────────
  /** Create a full backup file; returns its name, size and manifest. */
  async createFullBackup(reason: 'manual' | 'before-restore' = 'manual') {
    if (this.creating) throw new ConflictException('กำลังสำรองข้อมูลทั้งหมดอยู่ กรุณารอสักครู่');
    this.creating = true;
    const t = pgTarget();
    const ts = stamp();
    const name = `purim-full-${t.db.replace(/[^\w.-]/g, '_')}-${ts}${reason === 'before-restore' ? '-before-restore' : ''}${FULL_BACKUP_EXT}`;
    const dir = this.dir();
    const tmp = path.join(dir, `.full-tmp-${ts}-${randomBytes(3).toString('hex')}`);
    const part = path.join(dir, `${name}.part`);
    let writer: TarWriter | null = null;
    try {
      fs.mkdirSync(tmp, { recursive: true });
      const dump = path.join(tmp, 'database.dump');
      const r = await runPg('pg_dump', ['-d', t.db, '-Fc'], { stdoutFile: dump, timeoutMs: 60 * 60 * 1000 });
      if (r.code !== 0 || !fs.existsSync(dump) || fs.statSync(dump).size < 100) {
        throw new Error(`สำรองฐานข้อมูลไม่สำเร็จ: ${r.stderr.trim().slice(0, 300) || `exit ${r.code}`}`);
      }
      const list = await runPg('pg_restore', ['--list'], { stdinFile: dump, timeoutMs: 10 * 60 * 1000 });
      if (list.code !== 0) throw new Error(`ไฟล์ฐานข้อมูลที่สำรองอ่านไม่ได้: ${list.stderr.trim().slice(0, 300)}`);

      writer = new TarWriter(part);
      await writer.addFile('database.dump', dump);
      for (const [entry, src] of [
        ['config/.env', this.envFile()],
        ['config/.jwt-secret', this.jwtSecretFile()],
      ] as const) {
        if (fs.existsSync(src)) await writer.addFile(entry, src);
      }
      const uploads = this.uploadsDir();
      if (fs.existsSync(uploads)) {
        const walk = async (abs: string, rel: string) => {
          for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
            if (e.name.startsWith('.')) continue;
            const a = path.join(abs, e.name);
            const r2 = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory()) await walk(a, r2);
            else if (e.isFile()) await writer!.addFile(`uploads/${r2}`, a);
          }
        };
        await walk(uploads, '');
      }
      const info = await this.counts();
      const manifest: FullBackupManifest = {
        format: FULL_BACKUP_FORMAT,
        formatVersion: 1,
        createdAt: new Date().toISOString(),
        reason,
        appVersion: this.appVersion(),
        database: { name: t.db, migrations: await this.dbMigrations(t.db).catch(() => []) },
        counts: info.counts,
        lastSaleAt: info.lastSaleAt,
        files: writer.entries.map((e) => ({ path: e.name, size: e.size, sha256: e.sha256 })),
      };
      writer.addBuffer('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)));
      writer.close();
      writer = null;
      fs.renameSync(part, path.join(dir, name));
      const sizeBytes = fs.statSync(path.join(dir, name)).size;
      this.prune(dir, 5);
      const offsite = await this.copyOffsite(name);
      this.logger.log(`Full backup (${reason}) ${name} ${sizeBytes} bytes, ${manifest.files.length} files`);
      return { success: true, fileName: name, sizeBytes, createdAt: manifest.createdAt, manifest: this.summary(manifest), offsite };
    } catch (err) {
      writer?.abort();
      fs.rmSync(part, { force: true });
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Full backup failed: ${message}`);
      throw new BadRequestException(message);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      this.creating = false;
    }
  }

  /** Keep the newest `keep` full backups in a folder (pre-restore copies count too). */
  private prune(dir: string, keep: number) {
    const n = Math.max(1, parseInt(process.env.FULL_BACKUP_KEEP || String(keep), 10) || keep);
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^purim-full-.*\.purimbak$/.test(f))
      .sort((a, b) => b.replace(/^purim-full-.*?-(\d{8}_\d{6})/, '$1').localeCompare(a.replace(/^purim-full-.*?-(\d{8}_\d{6})/, '$1')));
    for (const old of files.slice(n)) fs.rmSync(path.join(dir, old), { force: true });
  }

  private async copyOffsite(name: string): Promise<{ ok: boolean; dir: string | null; message?: string }> {
    const dir = await this.backups.getOffsiteDir();
    if (!dir) return { ok: false, dir: null, message: 'ยังไม่ได้ตั้งโฟลเดอร์สำรองนอกเครื่อง' };
    try {
      await this.backups.checkWritableDir(dir);
      await fs.promises.copyFile(path.join(this.dir(), name), path.join(dir, `${name}.part`));
      await fs.promises.rename(path.join(dir, `${name}.part`), path.join(dir, name));
      this.prune(dir, 5);
      return { ok: true, dir };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Offsite copy of ${name} to ${dir} failed: ${message}`);
      return { ok: false, dir, message };
    }
  }

  private summary(m: FullBackupManifest) {
    return {
      createdAt: m.createdAt,
      reason: m.reason,
      appVersion: m.appVersion,
      database: m.database.name,
      migrationCount: m.database.migrations.length,
      counts: m.counts,
      lastSaleAt: m.lastSaleAt,
      photoCount: m.files.filter((f) => f.path.startsWith('uploads/')).length,
      hasSettings: m.files.some((f) => f.path === 'config/.env'),
    };
  }

  private readManifest(file: string): FullBackupManifest {
    let raw: Buffer | null;
    try {
      raw = readTarEntry(file, 'manifest.json');
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'ไฟล์สำรองเสียหาย');
    }
    if (!raw) throw new BadRequestException('ไม่ใช่ไฟล์สำรองข้อมูลทั้งหมดของ Purim POS (ไม่พบ manifest)');
    let m: FullBackupManifest;
    try {
      m = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new BadRequestException('ไฟล์สำรองเสียหาย (manifest อ่านไม่ได้)');
    }
    if (m?.format !== FULL_BACKUP_FORMAT || !Array.isArray(m.files)) throw new BadRequestException('ไม่ใช่ไฟล์สำรองข้อมูลทั้งหมดของ Purim POS');
    if (Number(m.formatVersion) > 1) throw new BadRequestException('ไฟล์สำรองนี้มาจากโปรแกรมเวอร์ชันใหม่กว่า — อัปเดตโปรแกรมก่อนกู้คืน');
    return m;
  }

  /** What a restore of this file would bring back (shown before the owner confirms). */
  async inspect(name: string) {
    const file = this.filePath(name);
    const stat = fs.statSync(file);
    const local = this.localMigrations();
    if (name.endsWith(FULL_BACKUP_EXT)) {
      const m = this.readManifest(file);
      const unknown = m.database.migrations.filter((x) => !local.includes(x));
      return {
        fileName: name,
        kind: 'full' as const,
        sizeBytes: stat.size,
        ...this.summary(m),
        newerThanProgram: unknown.length > 0,
      };
    }
    return { fileName: name, kind: 'database' as const, sizeBytes: stat.size, createdAt: stat.mtime.toISOString(), newerThanProgram: false };
  }

  // ───────────────────────────── upload (chunks, from the browser) ─────────────────────────────
  startUpload(fileName: string, size: number) {
    const base = path.basename(String(fileName || ''));
    const ext = base.toLowerCase().endsWith(FULL_BACKUP_EXT) ? 'purimbak' : base.toLowerCase().endsWith('.dump') ? 'dump' : '';
    if (!ext) throw new BadRequestException('เลือกไฟล์สำรองข้อมูล (.purimbak หรือ .dump) เท่านั้น');
    const n = Number(size);
    if (!Number.isFinite(n) || n < 100 || n > MAX_UPLOAD_BYTES) throw new BadRequestException('ขนาดไฟล์ไม่ถูกต้อง');
    // clean parts of uploads that never finished (older than a day)
    for (const f of fs.readdirSync(this.dir())) {
      if (!f.startsWith('.upload-')) continue;
      const full = path.join(this.dir(), f);
      try {
        if (Date.now() - fs.statSync(full).mtimeMs > 24 * 3600 * 1000) fs.rmSync(full, { force: true });
      } catch {
        /* gone */
      }
    }
    const id = randomBytes(16).toString('hex');
    const file = path.join(this.dir(), `.upload-${id}.part`);
    fs.writeFileSync(file, Buffer.alloc(0));
    this.uploads.set(id, { file, size: n, received: 0, name: base, ext, at: Date.now() });
    return { uploadId: id, chunkSize: CHUNK_BYTES };
  }

  async writeChunk(id: string, offset: number, req: NodeJS.ReadableStream) {
    const u = this.uploads.get(String(id));
    if (!u) throw new NotFoundException('ไม่พบการอัปโหลดนี้ — เริ่มอัปโหลดใหม่');
    if (Number(offset) !== u.received) throw new BadRequestException(`ลำดับข้อมูลไม่ตรง (ต้องเริ่มที่ ${u.received})`);
    const chunks: Buffer[] = [];
    let len = 0;
    await new Promise<void>((resolve, reject) => {
      req.on('data', (c: Buffer) => {
        len += c.length;
        if (len > CHUNK_BYTES + 1024) {
          reject(new BadRequestException('ข้อมูลแต่ละส่วนใหญ่เกินไป'));
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => resolve());
      req.on('error', reject);
    });
    if (u.received + len > u.size) throw new BadRequestException('ข้อมูลเกินขนาดไฟล์');
    await fs.promises.appendFile(u.file, Buffer.concat(chunks));
    u.received += len;
    u.at = Date.now();
    return { received: u.received, size: u.size };
  }

  finishUpload(id: string) {
    const u = this.uploads.get(String(id));
    if (!u) throw new NotFoundException('ไม่พบการอัปโหลดนี้ — เริ่มอัปโหลดใหม่');
    this.uploads.delete(String(id));
    const actual = fs.statSync(u.file).size;
    if (actual !== u.size) {
      fs.rmSync(u.file, { force: true });
      throw new BadRequestException(`อัปโหลดไม่ครบ (${actual} จาก ${u.size} ไบต์) — ลองใหม่`);
    }
    const clean = u.name.replace(/\.(purimbak|dump)$/i, '').replace(/[^\w.-]+/g, '_').slice(0, 80) || 'file';
    const name = `uploaded-${stamp()}-${clean}.${u.ext}`;
    fs.renameSync(u.file, path.join(this.dir(), name));
    // keep only the 3 newest uploaded files
    const uploaded = fs.readdirSync(this.dir()).filter((f) => /^uploaded-/.test(f)).sort().reverse();
    for (const old of uploaded.slice(3)) fs.rmSync(path.join(this.dir(), old), { force: true });
    return { fileName: name, sizeBytes: actual };
  }

  // ───────────────────────────── download links ─────────────────────────────
  /** Short-lived link, so the browser downloads a big file straight to disk (no copy in memory). */
  downloadLink(name: string) {
    this.filePath(name);
    const body = Buffer.from(JSON.stringify({ f: name, exp: Date.now() + TICKET_TTL_MS })).toString('base64url');
    const sig = createHmac('sha256', getJwtSecret()).update('backup-download:' + body).digest('base64url');
    return { url: `/api/server-control/backup-download?t=${body}.${sig}` };
  }

  resolveDownload(ticket: string): { file: string; name: string } {
    const [body, sig] = String(ticket || '').split('.');
    if (!body || !sig) throw new BadRequestException('ลิงก์ดาวน์โหลดไม่ถูกต้อง');
    const expect = createHmac('sha256', getJwtSecret()).update('backup-download:' + body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new BadRequestException('ลิงก์ดาวน์โหลดไม่ถูกต้อง');
    let p: { f: string; exp: number };
    try {
      p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      throw new BadRequestException('ลิงก์ดาวน์โหลดไม่ถูกต้อง');
    }
    if (!p?.f || Date.now() > Number(p.exp)) throw new BadRequestException('ลิงก์ดาวน์โหลดหมดอายุ — กดดาวน์โหลดใหม่');
    return { file: this.filePath(p.f), name: p.f };
  }

  // ───────────────────────────── restore ─────────────────────────────
  getStatus(): RestoreStatus {
    return this.status;
  }

  private step(key: string, state: RestoreStep['state'], message?: string) {
    const s = this.status.steps.find((x) => x.key === key);
    if (s) {
      s.state = state;
      if (message !== undefined) s.message = message;
    }
    if (state === 'running') this.status.message = s?.label || '';
    this.saveStatus();
  }

  /** Check the password of the signed-in admin, then start the restore in the background. */
  async startRestore(name: string, password: string, user: { id?: string; username?: string } | undefined, updateRunning: boolean) {
    if (this.status.state === 'running') throw new ConflictException('กำลังกู้คืนข้อมูลอยู่แล้ว');
    if (this.creating) throw new ConflictException('กำลังสำรองข้อมูลทั้งหมดอยู่ รอให้เสร็จก่อน');
    if (updateRunning) throw new ConflictException('กำลังอัปเดตโปรแกรมอยู่ รอให้เสร็จก่อน');
    const file = this.filePath(name);
    const key = `restore:${user?.id || 'unknown'}`;
    loginThrottle.assertAllowed(key);
    const u = user?.id ? await this.prisma.user.findUnique({ where: { id: user.id } }) : null;
    if (!u || !u.isActive || !(await bcrypt.compare(String(password || ''), u.password))) {
      loginThrottle.fail(key);
      throw new BadRequestException('รหัสผ่านไม่ถูกต้อง');
    }
    loginThrottle.succeed(key);
    // a full backup must be readable and made by a program this version understands, before anything stops
    if (name.endsWith(FULL_BACKUP_EXT)) {
      const info = await this.inspect(name);
      if (info.newerThanProgram) throw new BadRequestException('ไฟล์สำรองนี้มาจากโปรแกรมเวอร์ชันใหม่กว่าเครื่องนี้ — อัปเดตโปรแกรมก่อน แล้วค่อยกู้คืน');
    }
    this.status = {
      ...this.emptyStatus(),
      state: 'running',
      fileName: name,
      kind: name.endsWith(FULL_BACKUP_EXT) ? 'full' : 'database',
      startedAt: new Date().toISOString(),
      message: 'เริ่มกู้คืนข้อมูล',
      requestedBy: u.username,
      steps: STEP_LABELS.map(([k, label]) => ({ key: k, label, state: 'pending' as const })),
    };
    this.saveStatus();
    this.logger.warn(`Restore of ${name} started by ${u.username}`);
    void this.runRestore(file, name, u.username);
    return { started: true };
  }

  private async runRestore(file: string, name: string, username: string) {
    const t = pgTarget();
    const tmpDb = `${t.db}_restore_tmp`;
    const beforeDb = `${t.db}_before_restore`;
    const staging = path.join(this.dir(), `.restore-${stamp()}`);
    const full = name.endsWith(FULL_BACKUP_EXT);
    let swapped = false;
    let current = 'check';
    try {
      // 1. check the file (before anything stops)
      this.step('check', 'running');
      let dump = file;
      if (full) {
        const manifest = this.readManifest(file);
        fs.mkdirSync(staging, { recursive: true });
        const got = await extractTar(file, staging);
        for (const f of manifest.files) {
          const g = got.get(f.path);
          if (!g || g.size !== f.size || g.sha256 !== f.sha256) throw new Error(`ไฟล์สำรองเสียหาย: ${f.path} ไม่ตรงกับตอนสำรอง`);
        }
        dump = path.join(staging, 'database.dump');
        if (!fs.existsSync(dump)) throw new Error('ไม่พบฐานข้อมูลในไฟล์สำรอง');
      }
      const list = await runPg('pg_restore', ['--list'], { stdinFile: dump, timeoutMs: 10 * 60 * 1000 });
      if (list.code !== 0) throw new Error(`ไฟล์ฐานข้อมูลอ่านไม่ได้: ${list.stderr.trim().slice(0, 300)}`);
      this.step('check', 'done');

      // 2. stop taking new work
      current = 'lock';
      this.step('lock', 'running');
      maintenance.start(`restore ${name}`);
      await new Promise((r) => setTimeout(r, 1500)); // let requests already running finish
      this.step('lock', 'done');

      // 3. full backup of the current state (the way back)
      current = 'safety';
      this.step('safety', 'running');
      const safety = await this.createFullBackup('before-restore');
      this.status.safetyBackup = safety.fileName;
      this.step('safety', 'done', safety.fileName);

      // 4. restore into a new database
      current = 'database';
      this.step('database', 'running');
      let r = await psqlAdmin([
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${literal(tmpDb)} AND pid <> pg_backend_pid()`,
        `DROP DATABASE IF EXISTS ${ident(tmpDb)}`,
        `CREATE DATABASE ${ident(tmpDb)} TEMPLATE template0 ENCODING 'UTF8'`,
      ]);
      if (r.code !== 0) throw new Error(`สร้างฐานข้อมูลชั่วคราวไม่ได้: ${r.stderr.trim().slice(0, 300)}`);
      r = await runPg('pg_restore', ['-d', tmpDb, '--no-owner', '--no-privileges', '--exit-on-error'], { stdinFile: dump, timeoutMs: 2 * 60 * 60 * 1000 });
      if (r.code !== 0) throw new Error(`กู้คืนฐานข้อมูลไม่สำเร็จ: ${r.stderr.trim().slice(0, 400) || `exit ${r.code}`}`);
      const restoredMigrations = await this.dbMigrations(tmpDb);
      const local = this.localMigrations();
      const unknown = restoredMigrations.filter((m) => !local.includes(m));
      if (unknown.length) throw new Error('ไฟล์สำรองนี้มาจากโปรแกรมเวอร์ชันใหม่กว่าเครื่องนี้ — อัปเดตโปรแกรมก่อน แล้วค่อยกู้คืน');
      const missing = local.filter((m) => !restoredMigrations.includes(m));
      this.step('database', 'done');

      // 5. swap: the live database is renamed (kept), the restored one takes its name
      current = 'swap';
      this.step('swap', 'running');
      await this.prisma.$disconnect().catch(() => undefined);
      r = await psqlAdmin([
        `ALTER DATABASE ${ident(t.db)} WITH ALLOW_CONNECTIONS false`,
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN (${literal(t.db)}, ${literal(tmpDb)}, ${literal(beforeDb)}) AND pid <> pg_backend_pid()`,
        `DROP DATABASE IF EXISTS ${ident(beforeDb)}`,
        `ALTER DATABASE ${ident(t.db)} RENAME TO ${ident(beforeDb)}`,
        `ALTER DATABASE ${ident(tmpDb)} RENAME TO ${ident(t.db)}`,
        `ALTER DATABASE ${ident(beforeDb)} WITH ALLOW_CONNECTIONS true`,
      ]);
      if (r.code !== 0) {
        // put the live database back exactly as it was (whichever name it has now)
        await psqlAdmin([
          `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = ${literal(t.db)}) AND EXISTS (SELECT 1 FROM pg_database WHERE datname = ${literal(beforeDb)}) THEN EXECUTE 'ALTER DATABASE ${ident(beforeDb).replace(/'/g, "''")} RENAME TO ${ident(t.db).replace(/'/g, "''")}'; END IF; END $$`,
        ]);
        await psqlAdmin([`ALTER DATABASE ${ident(t.db)} WITH ALLOW_CONNECTIONS true`]);
        throw new Error(`สลับฐานข้อมูลไม่สำเร็จ: ${r.stderr.trim().slice(0, 300)}`);
      }
      swapped = true;
      this.status.previousDatabase = beforeDb;
      this.step('swap', 'done');

      // 6. bring an older backup up to this program's database version
      current = 'migrate';
      if (missing.length) {
        this.step('migrate', 'running', `${missing.length} รายการ`);
        const m = await this.runPrepareDatabase();
        if (m.code !== 0) throw new Error(`ปรับฐานข้อมูลไม่สำเร็จ: ${m.output.trim().slice(-400)}`);
        this.step('migrate', 'done');
      } else {
        this.step('migrate', 'skipped', 'ฐานข้อมูลตรงกับเวอร์ชันนี้แล้ว');
      }
      await this.prisma.$connect();

      // 7. photos and settings (full backups only)
      current = 'files';
      if (full) {
        this.step('files', 'running');
        this.restoreFiles(staging);
        this.step('files', 'done');
      } else {
        this.step('files', 'skipped', 'ไฟล์นี้มีเฉพาะฐานข้อมูล รูปสินค้าและการตั้งค่าเดิมยังอยู่');
      }

      await this.prisma.auditLog
        .create({ data: { action: 'DATA_RESTORE', entity: 'System', details: { fileName: name, by: username, safetyBackup: this.status.safetyBackup } } })
        .catch(() => undefined);

      // 8. start again with the restored data
      current = 'finish';
      this.status.state = 'running';
      if (process.env.PURIM_LAUNCHER === '1') {
        // the launcher (Installer/Server/setup/purim-server.js) starts the backend again within seconds;
        // a fresh start reloads every cache and the restored signing key
        this.status.restarting = true;
        this.step('finish', 'running', 'กำลังเริ่มระบบใหม่');
        this.logger.warn(`Restore of ${name} finished; restarting the backend`);
        setTimeout(() => process.exit(0), 1500);
      } else {
        this.status.state = 'done';
        this.status.finishedAt = new Date().toISOString();
        this.status.message = 'กู้คืนข้อมูลเสร็จแล้ว';
        this.step('finish', 'done', 'ควรรีสตาร์ทเซิร์ฟเวอร์อีกครั้ง');
        maintenance.stop();
        this.logger.warn(`Restore of ${name} finished`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Restore of ${name} failed at ${current}: ${message}`);
      if (swapped) {
        // the restored database is not usable: go back to the database that was live before
        const back = await psqlAdmin([
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${literal(t.db)} AND pid <> pg_backend_pid()`,
          `DROP DATABASE IF EXISTS ${ident(tmpDb)}`,
          `ALTER DATABASE ${ident(t.db)} RENAME TO ${ident(tmpDb)}`,
          `ALTER DATABASE ${ident(beforeDb)} RENAME TO ${ident(t.db)}`,
        ]);
        if (back.code !== 0) this.logger.error(`Rollback failed: ${back.stderr}`);
        this.status.previousDatabase = null;
      } else {
        await psqlAdmin([`DROP DATABASE IF EXISTS ${ident(tmpDb)}`]).catch(() => undefined);
      }
      await this.prisma.$connect().catch(() => undefined);
      this.step(current, 'failed', message);
      this.status.state = 'failed';
      this.status.finishedAt = new Date().toISOString();
      this.status.message = `กู้คืนไม่สำเร็จ: ${message} — ข้อมูลเดิมยังอยู่ครบ ไม่มีอะไรถูกเปลี่ยน`;
      this.saveStatus();
      maintenance.stop();
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  /** backend/scripts/prepare-database.js (migrate deploy) against the restored database. */
  private runPrepareDatabase(): Promise<{ code: number | null; output: string }> {
    const script = path.join(this.backendDir(), 'scripts', 'prepare-database.js');
    return new Promise((resolve) => {
      let output = '';
      const child = spawn(process.execPath, [script], { cwd: this.backendDir(), env: process.env, windowsHide: true });
      child.stdout.on('data', (d) => (output += d.toString()));
      child.stderr.on('data', (d) => (output += d.toString()));
      child.on('error', (e) => resolve({ code: -1, output: output + e.message }));
      child.on('close', (code) => resolve({ code, output }));
    });
  }

  /** uploads/ replaced by the backup's (old folder kept as uploads-before-restore), .jwt-secret, .env merged. */
  private restoreFiles(staging: string) {
    const current = this.uploadsDir();
    const incoming = path.join(staging, 'uploads');
    fs.mkdirSync(incoming, { recursive: true });
    const before = `${current}-before-restore`;
    fs.rmSync(before, { recursive: true, force: true });
    try {
      if (fs.existsSync(current)) fs.renameSync(current, before);
      fs.renameSync(incoming, current);
    } catch {
      // a locked folder (Windows): copy the photos over the current folder instead
      fs.mkdirSync(current, { recursive: true });
      fs.cpSync(incoming, current, { recursive: true, force: true });
    }
    const secret = path.join(staging, 'config', '.jwt-secret');
    if (fs.existsSync(secret) && !process.env.JWT_SECRET) fs.copyFileSync(secret, this.jwtSecretFile());
    const env = path.join(staging, 'config', '.env');
    if (fs.existsSync(env)) {
      const cur = fs.existsSync(this.envFile()) ? fs.readFileSync(this.envFile(), 'utf8') : '';
      if (cur) fs.writeFileSync(`${this.envFile()}.before-restore`, cur);
      fs.writeFileSync(this.envFile(), mergeEnv(cur, fs.readFileSync(env, 'utf8')));
    }
  }
}
