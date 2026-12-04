import { Controller, Get, Headers, NotFoundException, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import * as fs from 'fs';
import { CustomerDisplayService, mediaFilePath } from './customer-display.service';

/**
 * Ad files by URL (<img> / <video> cannot send the bearer token; the file is addressed by a random id and carries the
 * shop's own ads, nothing secret). Public on the LAN only: the tunnel middleware blocks everything outside
 * /api/public/shop/* (docs/staff-remote-access.md). Content never changes for an id, so it is cacheable for good.
 * Range requests are served from an fs stream (the Android WebView video element needs 206).
 */
@Controller('customer-display/media')
export class CustomerDisplayFilesController {
  constructor(private readonly service: CustomerDisplayService) {}

  @Get(':id/file')
  async file(
    @Param('id') id: string,
    @Query('h') h: string | undefined,
    @Headers('range') range: string | undefined,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res() res: Response,
  ) {
    const row = await this.service.find(id);
    if (!row || (h !== undefined && h !== row.sha256.slice(0, 16))) throw new NotFoundException('ไม่พบสื่อ');
    const file = mediaFilePath(row);
    let size: number;
    try { size = (await fs.promises.stat(file)).size; } catch { throw new NotFoundException('ไม่พบไฟล์'); }

    const etag = `"${row.sha256}"`;
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('ETag', etag);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', row.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    if (ifNoneMatch && ifNoneMatch === etag) {
      res.status(304).end();
      return;
    }

    let start = 0;
    let end = size - 1;
    let status = 200;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      // a multi-range request is answered with the whole file (allowed by RFC 9110); a malformed or empty one is a 416
      if (!/^bytes=.*,/.test(range)) {
        if (!m || (m[1] === '' && m[2] === '')) return this.unsatisfiable(res, size);
        if (m[1] === '') {
          const suffix = Number(m[2]);
          if (suffix === 0 || size === 0) return this.unsatisfiable(res, size);
          start = Math.max(0, size - suffix);
        } else {
          start = Number(m[1]);
          if (m[2] !== '') end = Math.min(end, Number(m[2]));
          if (start >= size || start > end) return this.unsatisfiable(res, size);
        }
        status = 206;
      }
    }
    res.status(status);
    if (status === 206) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    res.setHeader('Content-Length', String(size === 0 ? 0 : end - start + 1));
    if (size === 0) { res.end(); return; }
    const stream = fs.createReadStream(file, { start, end });
    stream.on('error', () => { if (!res.headersSent) res.status(500); res.destroy(); });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  private unsatisfiable(res: Response, size: number) {
    res.removeHeader('Content-Type');
    res.setHeader('Content-Range', `bytes */${size}`);
    res.status(416).end();
  }
}
