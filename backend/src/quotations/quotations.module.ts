import { Module } from '@nestjs/common';
import { OnlineShopModule } from '../online-shop/online-shop.module';
import { QuotationsController } from './quotations.controller';
import { QuotationsService } from './quotations.service';

@Module({
  imports: [OnlineShopModule],
  controllers: [QuotationsController],
  providers: [QuotationsService],
})
export class QuotationsModule {}
