import { Module } from '@nestjs/common';
import { ProductsModule } from '../products/products.module';
import { OnlineShopAdminController, OnlineShopPublicController } from './online-shop.controller';
import { OnlineShopService } from './online-shop.service';
import { LineService } from './line.service';
import { LineStaffService } from './line-staff.service';
import { LineChatService } from './line-chat.service';
import { LineWebhookController } from './line-webhook.controller';
import { ShopHomeService } from './shop-home.service';
import { PosBillLineService } from './pos-bill-line.service';

@Module({
  imports: [ProductsModule],
  controllers: [OnlineShopPublicController, OnlineShopAdminController, LineWebhookController],
  providers: [LineChatService, OnlineShopService, LineService, LineStaffService, ShopHomeService, PosBillLineService],
  exports: [LineStaffService, OnlineShopService],
})
export class OnlineShopModule {}
