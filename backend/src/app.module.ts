import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { QtyResponseInterceptor } from './common/qty-response.interceptor';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { ProductsModule } from './products/products.module';
import { CategoriesModule } from './categories/categories.module';
import { InventoryModule } from './inventory/inventory.module';
import { OrdersModule } from './orders/orders.module';
import { CustomersModule } from './customers/customers.module';
import { SettingsModule } from './settings/settings.module';
import { ReportsModule } from './reports/reports.module';
import { SuppliersModule } from './suppliers/suppliers.module';
import { PurchaseOrdersModule } from './purchase-orders/purchase-orders.module';
import { ShiftsModule } from './shifts/shifts.module';
import { DebtsModule } from './debts/debts.module';
import { PayablesModule } from './payables/payables.module';
import { SupplierReturnsModule } from './supplier-returns/supplier-returns.module';
import { ClaimsModule } from './claims/claims.module';
import { BankAccountsModule } from './bank-accounts/bank-accounts.module';
import { DocumentsModule } from './documents/documents.module';
import { EventsModule } from './events/events.module';
import { CustomerDisplayModule } from './customer-display/customer-display.module';
import { ServerControlModule } from './server-control/server-control.module';
import { VersionModule } from './version/version.module';
import { FinanceModule } from './finance/finance.module';
import { ApprovalsModule } from './approvals/approvals.module';
import { OnlineShopModule } from './online-shop/online-shop.module';
import { QuotationsModule } from './quotations/quotations.module';
import { ExportsModule } from './exports/exports.module';
import { publicExposureMiddleware } from './online-shop/public-exposure';
import { maintenanceMiddleware } from './server-control/maintenance';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    AuthModule,
    ProductsModule,
    CategoriesModule,
    InventoryModule,
    OrdersModule,
    CustomersModule,
    SettingsModule,
    ReportsModule,
    SuppliersModule,
    PurchaseOrdersModule,
    ShiftsModule,
    DebtsModule,
    PayablesModule,
    SupplierReturnsModule,
    ClaimsModule,
    BankAccountsModule,
    DocumentsModule,
    ServerControlModule,
    VersionModule,
    EventsModule,
    CustomerDisplayModule,
    FinanceModule,
    ApprovalsModule,
    OnlineShopModule,
    QuotationsModule,
    ExportsModule,
  ],
  controllers: [AppController],
  providers: [AppService, { provide: APP_INTERCEPTOR, useClass: QtyResponseInterceptor }],
})
export class AppModule implements NestModule {
  /**
   * Requests that came through the Cloudflare Tunnel reach only /api/public/shop/* (docs/online-shop.md);
   * while a restore runs every other API request answers 503 (docs/full-backup-restore.md).
   */
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(publicExposureMiddleware, maintenanceMiddleware).forRoutes('*');
  }
}

