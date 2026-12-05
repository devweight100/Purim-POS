import { BadRequestException, Body, CallHandler, ExecutionContext, Injectable, NestInterceptor, PayloadTooLargeException, Controller, Delete, Get, Param, Patch, Post, Put, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import multer, { diskStorage } from 'multer';
import { from, Observable } from 'rxjs';
import { mergeMap } from 'rxjs/operators';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { CustomerDisplayService, ensureMediaDir, maxUploadBytes } from './customer-display.service';

/**
 * multipart `file` to a temp file in the media dir (disk storage: a 100 MB video is never held in memory). Built per
 * request so the limit follows the environment; multer's English errors become Thai ones (413 keeps its status).
 */
@Injectable()
export class MediaUploadInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const upload = multer({
      limits: { fileSize: maxUploadBytes(), files: 1 },
      storage: diskStorage({
        destination: (_req, _file, cb) => { try { cb(null, ensureMediaDir()); } catch (e) { cb(e as Error, ''); } },
        filename: (_req, _file, cb) => cb(null, `.upload-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`),
      }),
    }).single('file');
    return from(new Promise<void>((resolve, reject) => {
      upload(http.getRequest(), http.getResponse(), (err: unknown) => {
        if (!err) return resolve();
        const code = (err as { code?: string }).code;
        if (code === 'LIMIT_FILE_SIZE') return reject(new PayloadTooLargeException('ไฟล์ต้องไม่เกิน 100MB'));
        // multer errors and a request that ended early (aborted / truncated body: busboy "Unexpected end of form")
        // are the client's problem, not a 500
        // server-side failures (EACCES / ENOSPC on the media dir) stay 500 so they point at the server
        const msg = err instanceof Error ? err.message : '';
        const clientSide = err instanceof multer.MulterError || code === 'ECONNRESET' || code === 'ECONNABORTED'
          || /unexpected end of form|aborted|malformed part header|multipart: boundary not found/i.test(msg);
        if (clientSide) return reject(new BadRequestException('อัปโหลดไฟล์ไม่สำเร็จ ลองใหม่อีกครั้ง'));
        reject(err);
      });
    })).pipe(mergeMap(() => next.handle()));
  }
}

export class UpdateMediaDto {
  @IsOptional() @IsInt() @Min(3) @Max(120) durationSec?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class ReorderDto {
  @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) ids!: string[];
}

/** Back-office management of the customer-display ad playlist (docs/android-pos.md). Never exposed to the tunnel. */
@Controller('customer-display')
export class CustomerDisplayController {
  constructor(private readonly service: CustomerDisplayService) {}

  @UseGuards(JwtAuthGuard)
  @Get('media')
  list() {
    return this.service.list();
  }

  /** Disk storage: a 100 MB video is never held in memory. The temp file sits in the media dir and is renamed to <sha256>.<ext>. */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'MANAGER')
  @Post('media')
  @UseInterceptors(MediaUploadInterceptor)
  async upload(@UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('ไม่พบไฟล์ที่อัปโหลด');
    // multer's name is latin1-decoded bytes; the owner's Thai file names arrive as UTF-8
    const name = Buffer.from(file.originalname || 'file', 'latin1').toString('utf8');
    return this.service.addFromTemp(file.path, name);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'MANAGER')
  @Patch('media/:id')
  update(@Param('id') id: string, @Body() body: UpdateMediaDto) {
    return this.service.update(id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'MANAGER')
  @Put('order')
  reorder(@Body() body: ReorderDto) {
    return this.service.reorder(body.ids);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'MANAGER')
  @Delete('media/:id')
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }
}
