import { Controller, Get, Post, Patch, Put, Body, UseGuards, UseInterceptors, UploadedFile, BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ServerControlService } from '../server-control/server-control.service';
import { JwtAuthGuard } from '../auth/auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles, RequirePermissions } from '../auth/roles.decorator';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { UpdateSettingsDto, SETTINGS_FIELDS } from './update-settings.dto';
import { levelNames, normalizeLevelCount } from '../../../shared/src/price-level';
import { membersAboveLevel } from '../customers/customer-list';

/** Images only: checked by MIME type AND extension, 5 MB max (served same-origin from /uploads). */
export const IMAGE_TYPES: Record<string, string[]> = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
};
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export function isAllowedImage(file: { mimetype?: string; originalname?: string }) {
  const ext = extname(String(file.originalname || '')).toLowerCase();
  const allowed = IMAGE_TYPES[String(file.mimetype || '').toLowerCase()];
  return Boolean(allowed && allowed.includes(ext));
}

const storageOptions = {
  storage: diskStorage({
    destination: './uploads',
    filename: (req, file, cb) => {
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
      const ext = extname(file.originalname).toLowerCase();
      cb(null, `${file.fieldname}-${uniqueSuffix}${ext}`);
    }
  }),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (req: any, file: Express.Multer.File, cb: (error: Error | null, accept: boolean) => void) => {
    if (!isAllowedImage(file)) return cb(new BadRequestException('รองรับเฉพาะไฟล์รูปภาพ PNG, JPG, WEBP หรือ GIF เท่านั้น'), false);
    cb(null, true);
  },
};

/** Never published pre-login: server paths and approval policy. */
const PRIVATE_FIELDS = ['backupOffsiteDir', 'approvalRules'] as const;
function publicSettings<T extends Record<string, any>>(s: T) {
  const out: Record<string, any> = { ...s };
  for (const k of PRIVATE_FIELDS) delete out[k];
  return out;
}

/** Default expense categories of a fresh install (same as the finance_ledger migration). */
const RESET_EXPENSE_CATEGORIES = [
  'ค่าเช่าที่',
  'ค่าไฟฟ้า / ค่าน้ำ',
  'เงินเดือน / ค่าแรง',
  'ค่าขนส่ง / น้ำมัน',
  'ค่าโทรศัพท์ / อินเทอร์เน็ต',
  'วัสดุสิ้นเปลือง / ถุง / บรรจุภัณฑ์',
  'ค่าซ่อมบำรุง',
  'ค่าธรรมเนียมธนาคาร / บัตร',
  'ภาษี / ค่าธรรมเนียมราชการ',
  'ค่าใช้จ่ายเบ็ดเตล็ด',
];

@Controller('settings')
export class SettingsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly serverControl: ServerControlService,
  ) {}

  @Get()
  async getSettings() {
    try {
      let settings = await this.prisma.storeSettings.findFirst();
      if (!settings) {
        settings = await this.prisma.storeSettings.create({ data: {} });
      }
      return this.withLevels(settings);
    } catch (err) {
      return {
        storeName: 'ร้านปุริม POS',
        branchName: 'สำนักงานใหญ่',
        vatRate: 7,
        pointsPerBaht: 0.01,
        pointValue: 1,
      };
    }
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'MANAGER')
  @RequirePermissions('MANAGE_SETTINGS')
  @Patch()
  async updateSettings(@Body() body: UpdateSettingsDto) {
    return this.applySettings(body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'MANAGER')
  @RequirePermissions('MANAGE_SETTINGS')
  @Put()
  async putSettings(@Body() body: UpdateSettingsDto) {
    return this.applySettings(body);
  }

  /** Public settings + level names / used levels + `settingsVersion` (changes whenever any of it was saved). */
  private async withLevels(settings: { updatedAt: Date } & Record<string, any>) {
    const { updatedAt: levelNamesAt, ...levels } = await this.levelInfo();
    const settingsVersion = `${new Date(settings.updatedAt).getTime()}-${levelNamesAt ? new Date(levelNamesAt).getTime() : 0}`;
    return { ...publicSettings(settings), ...levels, settingsVersion };
  }

  /**
   * Price level names (online shop config, also used by the POS offline) and the levels some active product has a
   * price at (the POS offers those for a walk-in bill). Not secret: the shop shows the names to every visitor.
   */
  private async levelInfo() {
    const [cfg, used] = await Promise.all([
      this.prisma.onlineShopConfig.findUnique({ where: { id: 1 }, select: { levelNames: true, updatedAt: true } }).catch(() => null),
      this.prisma.$queryRaw<{ l2: boolean; l3: boolean; l4: boolean; l5: boolean }[]>`
        SELECT bool_or(COALESCE(p.price_level_2, 0) > 0 OR COALESCE(u.l2, false)) AS l2,
               bool_or(COALESCE(p.price_level_3, 0) > 0 OR COALESCE(u.l3, false)) AS l3,
               bool_or(COALESCE(p.price_level_4, 0) > 0 OR COALESCE(u.l4, false)) AS l4,
               bool_or(COALESCE(p.price_level_5, 0) > 0 OR COALESCE(u.l5, false)) AS l5
        FROM products p
        LEFT JOIN (SELECT product_id, bool_or(price_level_2 > 0) AS l2, bool_or(price_level_3 > 0) AS l3,
                          bool_or(price_level_4 > 0) AS l4, bool_or(price_level_5 > 0) AS l5
                   FROM product_packaging_units GROUP BY product_id) u ON u.product_id = p.id
        WHERE p.is_active AND NOT p.is_service`.catch(() => []),
    ]);
    const u = used[0];
    // ราคา 1 + every level some product has a price at; a shop without any yet gets 1-3 (retail / wholesale / special)
    // only the levels the shop shows (setting priceLevelCount)
    const count = normalizeLevelCount((await this.prisma.storeSettings.findFirst({ select: { priceLevelCount: true } }).catch(() => null))?.priceLevelCount);
    const levels = [2, 3, 4, 5].filter((l) => (u as Record<string, boolean> | undefined)?.[`l${l}`]);
    const usedLevels = [1, ...(levels.length ? levels : [2, 3])].filter((l) => l <= count);
    return { levelNames: levelNames(cfg?.levelNames), usedLevels, updatedAt: cfg?.updatedAt ?? null };
  }

  /** Only whitelisted, validated fields reach the database (no id/createdAt/approvalRules/backupOffsiteDir). */
  private async applySettings(body: Partial<UpdateSettingsDto>) {
    const data: Record<string, any> = {};
    for (const k of SETTINGS_FIELDS) {
      if ((body as any)?.[k] !== undefined) data[k] = (body as any)[k];
    }
    if (data.loyaltyConfig === null) data.loyaltyConfig = undefined;
    if (data.receiptOptions === null) data.receiptOptions = Prisma.DbNull; // back to the defaults
    const settings = await this.prisma.storeSettings.findFirst();
    // fewer price levels: refused while a member still sells at a level that would be hidden (owner 2026-12-17)
    if (data.priceLevelCount !== undefined && data.priceLevelCount < normalizeLevelCount(settings?.priceLevelCount)) {
      const above = await membersAboveLevel(this.prisma, data.priceLevelCount);
      if (above.length) {
        const list = above.map((r) => `ระดับ ${r.level} ${r.count} คน`).join(', ');
        throw new BadRequestException(`ยังมีสมาชิกใช้ราคาระดับที่จะซ่อน (${list}) กรุณาย้ายสมาชิกไประดับ 1-${data.priceLevelCount} ก่อน (หน้า ลูกค้าสมาชิก > กรองระดับราคา)`);
      }
    }
    const saved = settings
      ? await this.prisma.storeSettings.update({ where: { id: settings.id }, data })
      : await this.prisma.storeSettings.create({ data });
    return this.withLevels(saved);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'MANAGER')
  @RequirePermissions('MANAGE_SETTINGS')
  @Post('upload-qr')
  @UseInterceptors(FileInterceptor('file', storageOptions))
  async uploadQr(@UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('กรุณาเลือกไฟล์รูปภาพ');
    const url = `/uploads/${file.filename}`;
    await this.applySettings({ qrImageUrl: url });
    return { url };
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'MANAGER')
  @RequirePermissions('MANAGE_SETTINGS')
  @Post('upload-logo')
  @UseInterceptors(FileInterceptor('file', storageOptions))
  async uploadLogo(@UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('กรุณาเลือกไฟล์รูปภาพ');
    const url = `/uploads/${file.filename}`;
    await this.applySettings({ logoUrl: url });
    return { url };
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('reset-database')
  async resetDatabase() {
    // Empty EVERY table (read from the database, so a table added later can never be missed -
    // the old hand-written list left the cash ledger, expenses, returns and approvals behind).
    // Kept: users (admin only, below), store settings and the migration history.
    // A backup is taken first; no backup -> nothing is deleted.
    const backupFile = await this.serverControl.backupBeforeWipe();
    if (!backupFile) {
      throw new BadRequestException('สำรองข้อมูลก่อนล้างไม่สำเร็จ จึงยังไม่ได้ลบข้อมูลใด ๆ กรุณาตรวจสอบหน้า "สำรองข้อมูล" แล้วลองใหม่');
    }
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ tablename: string }[]>`
        SELECT tablename FROM pg_tables
        WHERE schemaname = current_schema()
          AND tablename NOT IN ('users', 'store_settings', '_prisma_migrations')`;
      const tables = rows.map((r) => r.tablename).filter((t) => /^[a-z0-9_]+$/.test(t));
      if (tables.length > 0) {
        await tx.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
      }
      await tx.user.deleteMany({ where: { username: { not: 'admin' } } });
      // a fresh install comes with these expense categories (migration 20261107000000_finance_ledger)
      await tx.expenseCategory.createMany({
        data: RESET_EXPENSE_CATEGORIES.map((name, i) => ({ name, sortOrder: i + 1 })),
        skipDuplicates: true,
      });
      return {
        success: true,
        clearedTables: tables.length,
        backupFile,
        message: `ล้างข้อมูลทั้งหมดเรียบร้อยแล้ว (รวมยอดเงินในการเงิน) คงเหลือเฉพาะผู้ใช้งาน admin และการตั้งค่าร้าน — สำรองข้อมูลก่อนล้างไว้ที่ ${backupFile}`,
      };
    }, { timeout: 60000 });
  }

}
