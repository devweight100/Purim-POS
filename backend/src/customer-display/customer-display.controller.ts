import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Put, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { diskStorage } from 'multer';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { CustomerDisplayService, MAX_VIDEO_BYTES, ensureMediaDir } from './customer-display.service';

export class UpdateMediaDto {
  @IsOptional() @IsInt() @Min(3) @Max(120) durationSec?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class ReorderDto {
  @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) ids!: string[];
}

/** Back-office management of the customer-display ad playlist (docs/customer-display.md). Never exposed to the tunnel. */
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
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_VIDEO_BYTES, files: 1 },
      storage: diskStorage({
        destination: (_req, _file, cb) => { try { cb(null, ensureMediaDir()); } catch (e) { cb(e as Error, ''); } },
        filename: (_req, _file, cb) => cb(null, `.upload-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`),
      }),
    }),
  )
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
