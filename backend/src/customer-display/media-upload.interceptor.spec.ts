import { BadRequestException, CallHandler, ExecutionContext } from '@nestjs/common';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { lastValueFrom, of } from 'rxjs';
import { MediaUploadInterceptor } from './customer-display.controller';

function contextFor(body: string): ExecutionContext {
  const req = Object.assign(new PassThrough(), {
    headers: { 'content-type': 'multipart/form-data; boundary=XYZ', 'content-length': String(Buffer.byteLength(body)) },
    method: 'POST',
  });
  req.end(body);
  return { switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({}) }) } as unknown as ExecutionContext;
}
const next: CallHandler = { handle: () => of('handled') };

describe('MediaUploadInterceptor', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cd-upload-')); process.env.CUSTOMER_DISPLAY_MEDIA_DIR = dir; });
  afterEach(() => { delete process.env.CUSTOMER_DISPLAY_MEDIA_DIR; rmSync(dir, { recursive: true, force: true }); });

  it('a truncated multipart body (aborted upload) is a Thai 400, not a 500', async () => {
    const truncated = '--XYZ\r\nContent-Disposition: form-data; name="file"; filename="a.mp4"\r\nContent-Type: video/mp4\r\n\r\nabcdef';
    const err = await lastValueFrom(new MediaUploadInterceptor().intercept(contextFor(truncated), next)).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).message).toBe('อัปโหลดไฟล์ไม่สำเร็จ ลองใหม่อีกครั้ง');
    expect(readdirSync(dir).filter((f) => f.startsWith('.upload-'))).toEqual([]);
  });

  it('a server-side storage failure stays an error (not reported as the client\'s fault)', async () => {
    const blocker = join(dir, 'not-a-dir');
    writeFileSync(blocker, 'x'); // media dir path is a file → mkdir fails on the server side
    process.env.CUSTOMER_DISPLAY_MEDIA_DIR = join(blocker, 'media');
    const ok = '--XYZ\r\nContent-Disposition: form-data; name="file"; filename="a.mp4"\r\nContent-Type: video/mp4\r\n\r\nabcdef\r\n--XYZ--\r\n';
    const err = await lastValueFrom(new MediaUploadInterceptor().intercept(contextFor(ok), next)).catch((e) => e);
    expect(err).toBeTruthy(); // fs error from another realm under jest, so no toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(BadRequestException);
    expect((err as { code?: string }).code).toMatch(/^E/);
  });

  it('a complete body passes through to the handler', async () => {
    const ok = '--XYZ\r\nContent-Disposition: form-data; name="file"; filename="a.mp4"\r\nContent-Type: video/mp4\r\n\r\nabcdef\r\n--XYZ--\r\n';
    await expect(lastValueFrom(new MediaUploadInterceptor().intercept(contextFor(ok), next))).resolves.toBe('handled');
  });
});
