import { Controller, Get, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles, RequirePermissions } from '../auth/roles.decorator';
import { ReportsService } from './reports.service';

@UseGuards(JwtAuthGuard, RolesGuard)
@RequirePermissions('VIEW_REPORTS')
@Controller('reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  /**
   * ?range=today|7days|30days|month|all (default today) or startDate/endDate (YYYY-MM-DD = Bangkok day)
   * &top=N (top products, default 5, max 50) &compare=1 (adds `previous`: the period before, same length)
   * One-day periods also get `hourly` (24 Bangkok hours).
   */
  @Get('dashboard')
  async getDashboard(
    @Request() req: any,
    @Query('range') range?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('top') top?: string,
    @Query('compare') compare?: string,
  ) {
    return this.reportsService.getDashboard({ range, startDate, endDate, top, compare }, req?.user);
  }

  @Get('sales-summary')
  async getSalesSummary(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.reportsService.getSalesSummary(startDate, endDate);
  }

  /**
   * Every figure of the Reports page for a period, computed on the server.
   * ?range=today|yesterday|7days|30days|thisMonth|lastMonth|thisYear|all|custom (default 30days)
   * &start=YYYY-MM-DD&end=YYYY-MM-DD (custom; Bangkok days, end inclusive)
   * &tab=sales|bestsellers|inventory|payments|customers|purchases (omit for all)
   * Long lists (best sellers, inventory, customers) are paged: &page=1&limit=50 (max 500)&q=search
   * &sort=quantity|revenue|profit|margin (bestsellers) or spent|debt|orders|name (customers)
   * &list=all|deadstock|lowstock (inventory) or all|members (customers) &categoryId=... &supplierId=...
   */
  @Get('tabs')
  async getReportTabs(
    @Request() req: any,
    @Query('range') range?: string,
    @Query('start') start?: string,
    @Query('end') end?: string,
    @Query('tab') tab?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('q') q?: string,
    @Query('sort') sort?: string,
    @Query('list') list?: string,
    @Query('categoryId') categoryId?: string,
    @Query('supplierId') supplierId?: string,
  ) {
    return this.reportsService.getReportTabs({ range, start, end, tab, page, limit, q, sort, list, categoryId, supplierId }, req?.user);
  }

  /**
   * One member's purchases: ?customerId=...&range=...&start=&end= (as /reports/tabs).
   * Summary, monthly totals, the latest 200 bills and the top 200 products bought (docs/member-purchase-report.md).
   */
  @Get('member-purchases')
  async getMemberPurchases(
    @Query('customerId') customerId?: string,
    @Query('range') range?: string,
    @Query('start') start?: string,
    @Query('end') end?: string,
  ) {
    return this.reportsService.getMemberPurchases({ customerId, range, start, end });
  }

  /**
   * Products by supplier (owner 2027-01-02, docs/supplier-products-report.md): ?supplierId= . Every active product
   * bound to it or bought from it, stock / low-stock level / sold in 30 days / on order / last purchase (cost for
   * cost viewers only). Also for PO makers (the PO window's supplier list).
   */
  @RequirePermissions('VIEW_REPORTS', 'MANAGE_PURCHASES')
  @Get('supplier-products')
  async getSupplierProducts(@Request() req: any, @Query('supplierId') supplierId?: string) {
    return this.reportsService.supplierProducts(String(supplierId ?? ''), req?.user);
  }

  @Get('analytics')
  async getFullAnalytics(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.reportsService.getFullAnalytics(startDate, endDate);
  }
}
