import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { CustomerDisplayMedia } from '@prisma/client';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../prisma/prisma.service';
import { sniffMedia } from './media-sniff';

export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
/** Upload limit (CUSTOMER_DISPLAY_MAX_UPLOAD_BYTES lowers it, used by e2e). */
export function maxUploadBytes(): number {
  const n = Number(process.env.CUSTOMER_DISPLAY_MAX_UPLOAD_BYTES);
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_VIDEO_BYTES) : MAX_VIDEO_BYTES;
}
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** Where the ad files live: <install dir>/data/customer-display (CUSTOMER_DISPLAY_MEDIA_DIR overrides, used by e2e). */
export function mediaDir(): string {
  if (process.env.CUSTOMER_DISPLAY_MEDIA_DIR) return process.env.CUSTOMER_DISPLAY_MEDIA_DIR;
  const install = process.env.PURIM_INSTALL_DIR || path.resolve(process.cwd(), '..');
  return path.join(install, 'data', 'customer-display');
}

export function ensureMediaDir(): string {
  const dir = mediaDir();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function mediaFilePath(m: Pick<CustomerDisplayMedia, 'sha256' | 'fileExt'>): string {
  return path.join(mediaDir(), `${m.sha256}.${m.fileExt}`);
}

@Injectable()
export class CustomerDisplayService {
  private readonly logger = new Logger(CustomerDisplayService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
  ) {}

  private view(m: CustomerDisplayMedia) {
    return {
      id: m.id,
      kind: m.kind,
      url: `/api/customer-display/media/${m.id}/file?h=${m.sha256.slice(0, 16)}`,
      durationSec: m.durationSec,
      isActive: m.isActive,
      sortOrder: m.sortOrder,
      originalName: m.originalName,
      sizeBytes: m.sizeBytes,
    };
  }

  private changed(ids: string[] = []) {
    this.events.emit('customerDisplay', ids);
  }

  async list() {
    const rows = await this.prisma.customerDisplayMedia.findMany({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] });
    const version = createHash('sha1')
      .update(JSON.stringify(rows.map((r) => [r.id, r.sha256, r.durationSec, r.sortOrder, r.isActive, r.updatedAt.getTime()])))
      .digest('hex')
      .slice(0, 16);
    return { items: rows.map((r) => this.view(r)), version };
  }

  async find(id: string) {
    return this.prisma.customerDisplayMedia.findUnique({ where: { id } });
  }

  /**
   * `tmpPath` is the multer temp file inside the media dir. It is identified by content (never by the client's
   * name / MIME), hashed from a stream, then renamed to <sha256>.<ext>; on any rejection the temp file is deleted.
   */
  async addFromTemp(tmpPath: string, originalName: string) {
    let renamedTo: string | null = null;
    try {
      const size = (await fs.promises.stat(tmpPath)).size;
      const head = Buffer.alloc(16);
      const fh = await fs.promises.open(tmpPath, 'r');
      let n = 0;
      try { n = (await fh.read(head, 0, 16, 0)).bytesRead; } finally { await fh.close(); }
      const sniffed = sniffMedia(head.subarray(0, n));
      if (!sniffed) throw new BadRequestException('รองรับเฉพาะรูป JPG / PNG / WebP และวิดีโอ MP4 เท่านั้น');
      if (sniffed.kind === 'IMAGE' && size > MAX_IMAGE_BYTES) throw new BadRequestException('รูปต้องไม่เกิน 10MB');
      if (size > MAX_VIDEO_BYTES) throw new BadRequestException('ไฟล์ต้องไม่เกิน 100MB');
      const sha256 = await new Promise<string>((resolve, reject) => {
        const h = createHash('sha256');
        fs.createReadStream(tmpPath).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')));
      });
      const target = path.join(path.dirname(tmpPath), `${sha256}.${sniffed.ext}`);
      if (fs.existsSync(target)) await fs.promises.unlink(tmpPath);
      else { await fs.promises.rename(tmpPath, target); renamedTo = target; }
      const last = await this.prisma.customerDisplayMedia.aggregate({ _max: { sortOrder: true } });
      const row = await this.prisma.customerDisplayMedia.create({
        data: {
          kind: sniffed.kind,
          originalName: (originalName || 'file').slice(0, 200),
          mimeType: sniffed.mime,
          sizeBytes: size,
          sha256,
          fileExt: sniffed.ext,
          sortOrder: (last._max.sortOrder ?? -1) + 1,
        },
      });
      this.changed([row.id]);
      return this.view(row);
    } catch (e) {
      await fs.promises.unlink(tmpPath).catch(() => undefined);
      // the row was not created: do not leave the file we just moved into place behind (unless another row uses it)
      if (renamedTo) {
        const hash = path.basename(renamedTo).split('.')[0];
        const used = await this.prisma.customerDisplayMedia.count({ where: { sha256: hash } }).catch(() => 1);
        if (!used) await fs.promises.unlink(renamedTo).catch(() => undefined);
      }
      throw e;
    }
  }

  async update(id: string, data: { durationSec?: number; isActive?: boolean }) {
    const exists = await this.find(id);
    if (!exists) throw new NotFoundException('ไม่พบสื่อ');
    const row = await this.prisma.customerDisplayMedia.update({
      where: { id },
      data: {
        ...(data.durationSec !== undefined ? { durationSec: data.durationSec } : {}),
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
      },
    });
    this.changed([id]);
    return this.view(row);
  }

  /** Listed ids come first in the given order; media not listed keep their relative order after them. */
  async reorder(ids: string[]) {
    const rows = await this.prisma.customerDisplayMedia.findMany({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], select: { id: true } });
    const known = new Set(rows.map((r) => r.id));
    const seen = new Set<string>();
    const first = ids.filter((i) => known.has(i) && !seen.has(i) && seen.add(i));
    const full = [...first, ...rows.map((r) => r.id).filter((i) => !seen.has(i))];
    await this.prisma.$transaction(full.map((id, i) => this.prisma.customerDisplayMedia.update({ where: { id }, data: { sortOrder: i } })));
    this.changed(full);
    return this.list();
  }

  async remove(id: string) {
    const row = await this.find(id);
    if (!row) throw new NotFoundException('ไม่พบสื่อ');
    await this.prisma.customerDisplayMedia.delete({ where: { id } });
    const stillUsed = await this.prisma.customerDisplayMedia.count({ where: { sha256: row.sha256 } });
    if (!stillUsed) {
      await fs.promises.unlink(mediaFilePath(row)).catch((e) => {
        if (e?.code !== 'ENOENT') this.logger.warn(`could not delete ${row.sha256}.${row.fileExt}: ${e?.message}`);
      });
    }
    this.changed([id]);
    return { ok: true };
  }
}
