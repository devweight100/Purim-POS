import { Body, Controller, Get, Param, Patch, Post, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { RequirePermissions } from '../auth/roles.decorator';
import { QuotationsService } from './quotations.service';

/** ใบเสนอราคา (back office; docs/quotations-and-picking-check.md) — the same staff right as the orders menus. */
@UseGuards(JwtAuthGuard, RolesGuard)
@RequirePermissions('POS_SELL')
@Controller('quotations')
export class QuotationsController {
  constructor(private readonly quotations: QuotationsService) {}

  @Get()
  list(@Query() q: any) {
    return this.quotations.list(q);
  }

  @Get(':id')
  detail(@Param('id') id: string) {
    return this.quotations.detail(id);
  }

  @Post()
  create(@Body() body: any, @Request() req: any) {
    return this.quotations.create(body, req.user);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: any) {
    return this.quotations.update(id, body);
  }

  @Post(':id/cancel')
  cancel(@Param('id') id: string, @Request() req: any) {
    return this.quotations.cancel(id, req.user);
  }

  /** "เปลี่ยนเป็นบิลสั่งของ" */
  @Post(':id/convert')
  convert(@Param('id') id: string, @Request() req: any) {
    return this.quotations.convert(id, req.user);
  }
}
