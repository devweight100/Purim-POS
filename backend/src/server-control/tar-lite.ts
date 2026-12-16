import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';

/**
 * Minimal tar (ustar) writer and reader for the full backup file (docs/full-backup-restore.md).
 * No dependency: the archive holds a few known entries (manifest, database dump, config files, product photos)
 * with short names. Names are UTF-8; directories are implied by the file paths.
 */

const BLOCK = 512;

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, '0') + '\0';
}

/** Split a POSIX path into ustar prefix (<=155 bytes) and name (<=100 bytes). */
function splitName(name: string): { prefix: string; base: string } {
  if (Buffer.byteLength(name) <= 100) return { prefix: '', base: name };
  const parts = name.split('/');
  for (let i = 1; i < parts.length; i++) {
    const prefix = parts.slice(0, i).join('/');
    const base = parts.slice(i).join('/');
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(base) <= 100) return { prefix, base };
  }
  throw new Error(`ชื่อไฟล์ยาวเกินไป: ${name}`);
}

export function tarHeader(name: string, size: number, mtime: Date = new Date()): Buffer {
  const h = Buffer.alloc(BLOCK, 0);
  const { prefix, base } = splitName(name);
  h.write(base, 0, 100, 'utf8');
  h.write(octal(0o644, 8), 100, 8, 'ascii');
  h.write(octal(0, 8), 108, 8, 'ascii');
  h.write(octal(0, 8), 116, 8, 'ascii');
  h.write(octal(size, 12), 124, 12, 'ascii');
  h.write(octal(Math.floor(mtime.getTime() / 1000), 12), 136, 12, 'ascii');
  h.write('        ', 148, 8, 'ascii'); // checksum placeholder
  h.write('0', 156, 1, 'ascii'); // regular file
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  h.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return h;
}

export interface TarEntryInfo {
  name: string;
  size: number;
  sha256: string;
}

/** Writes a tar file entry by entry; every entry's SHA-256 is computed while writing. */
export class TarWriter {
  private fd: number;
  readonly entries: TarEntryInfo[] = [];

  constructor(file: string) {
    this.fd = fs.openSync(file, 'w');
  }

  addBuffer(name: string, data: Buffer) {
    fs.writeSync(this.fd, tarHeader(name, data.length));
    fs.writeSync(this.fd, data);
    this.pad(data.length);
    this.entries.push({ name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') });
  }

  async addFile(name: string, source: string) {
    const size = fs.statSync(source).size;
    fs.writeSync(this.fd, tarHeader(name, size, fs.statSync(source).mtime));
    const hash = createHash('sha256');
    let written = 0;
    await new Promise<void>((resolve, reject) => {
      const rs = fs.createReadStream(source, { highWaterMark: 1024 * 1024 });
      rs.on('data', (chunk: string | Buffer) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        // never write more than the size in the header (a file that grows while being read)
        const part = buf.subarray(0, Math.max(0, size - written));
        if (part.length) {
          fs.writeSync(this.fd, part);
          hash.update(part);
          written += part.length;
        }
      });
      rs.on('error', reject);
      rs.on('end', () => resolve());
    });
    if (written < size) throw new Error(`อ่านไฟล์ไม่ครบ: ${name}`);
    this.pad(size);
    this.entries.push({ name, size, sha256: hash.digest('hex') });
  }

  private pad(size: number) {
    const rest = size % BLOCK;
    if (rest) fs.writeSync(this.fd, Buffer.alloc(BLOCK - rest, 0));
  }

  close() {
    fs.writeSync(this.fd, Buffer.alloc(BLOCK * 2, 0));
    fs.closeSync(this.fd);
  }

  abort() {
    try {
      fs.closeSync(this.fd);
    } catch {
      /* already closed */
    }
  }
}

function readString(buf: Buffer, start: number, len: number): string {
  const slice = buf.subarray(start, start + len);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
}

/** A safe relative path inside the archive (no absolute paths, no "..", no drive letters). */
export function safeEntryName(name: string): string | null {
  const clean = name.replace(/\\/g, '/');
  if (!clean || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) return null;
  const parts = clean.split('/');
  if (parts.some((p) => p === '..' || p === '')) return null;
  return parts.join('/');
}

/** List the entries of a tar file (name, size, data offset). Throws on a damaged archive. */
export function listTar(file: string): { name: string; size: number; offset: number }[] {
  const fd = fs.openSync(file, 'r');
  try {
    const total = fs.fstatSync(fd).size;
    const out: { name: string; size: number; offset: number }[] = [];
    const h = Buffer.alloc(BLOCK);
    let pos = 0;
    while (pos + BLOCK <= total) {
      fs.readSync(fd, h, 0, BLOCK, pos);
      if (h.every((b) => b === 0)) return out; // end of archive
      let sum = 0;
      for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
      const stored = parseInt(readString(h, 148, 8).trim(), 8);
      if (stored !== sum) throw new Error('ไฟล์สำรองเสียหาย (checksum ของ tar ไม่ตรง)');
      const size = parseInt(readString(h, 124, 12).trim() || '0', 8);
      const type = String.fromCharCode(h[156] || 48);
      const prefix = readString(h, 345, 155);
      const base = readString(h, 0, 100);
      const name = prefix ? `${prefix}/${base}` : base;
      const offset = pos + BLOCK;
      if (offset + size > total) throw new Error('ไฟล์สำรองไม่ครบ (ถูกตัดกลางคัน)');
      if (type === '0' || type === '\0') out.push({ name, size, offset });
      pos = offset + Math.ceil(size / BLOCK) * BLOCK;
    }
    throw new Error('ไฟล์สำรองไม่ครบ (ไม่พบจุดสิ้นสุดไฟล์)');
  } finally {
    fs.closeSync(fd);
  }
}

/** Extract every regular file of a tar into `dest`; returns name -> {size, sha256}. */
export async function extractTar(file: string, dest: string): Promise<Map<string, { size: number; sha256: string }>> {
  const entries = listTar(file);
  const result = new Map<string, { size: number; sha256: string }>();
  const root = path.resolve(dest);
  for (const e of entries) {
    const rel = safeEntryName(e.name);
    if (!rel) throw new Error(`ชื่อไฟล์ในไฟล์สำรองไม่ปลอดภัย: ${e.name}`);
    const target = path.resolve(root, ...rel.split('/'));
    if (!target.startsWith(root + path.sep)) throw new Error(`ชื่อไฟล์ในไฟล์สำรองไม่ปลอดภัย: ${e.name}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const hash = createHash('sha256');
    await new Promise<void>((resolve, reject) => {
      if (e.size === 0) {
        fs.writeFileSync(target, Buffer.alloc(0));
        return resolve();
      }
      const rs = fs.createReadStream(file, { start: e.offset, end: e.offset + e.size - 1, highWaterMark: 1024 * 1024 });
      const ws = fs.createWriteStream(target);
      rs.on('data', (c: string | Buffer) => hash.update(c));
      rs.on('error', reject);
      ws.on('error', reject);
      ws.on('finish', () => resolve());
      rs.pipe(ws);
    });
    result.set(rel, { size: e.size, sha256: hash.digest('hex') });
  }
  return result;
}

/** Read one small entry (e.g. manifest.json) without extracting the archive. */
export function readTarEntry(file: string, name: string, maxBytes = 5 * 1024 * 1024): Buffer | null {
  const e = listTar(file).find((x) => x.name === name);
  if (!e || e.size > maxBytes) return null;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(e.size);
    fs.readSync(fd, buf, 0, e.size, e.offset);
    return buf;
  } finally {
    fs.closeSync(fd);
  }
}
