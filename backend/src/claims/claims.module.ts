import { Module } from '@nestjs/common';
import { ClaimsService } from './claims.service';
import { ClaimsController } from './claims.controller';
import { ClaimScreensService } from './claim-screens.service';
import { PrismaModule } from '../prisma/prisma.module';
import { ShiftsModule } from '../shifts/shifts.module';
import { InventoryModule } from '../inventory/inventory.module';
import { ClaimStockAdjustService } from './claim-stock-adjust.service';

@Module({
  imports: [PrismaModule, ShiftsModule, InventoryModule],
  controllers: [ClaimsController],
  providers: [ClaimsService, ClaimScreensService, ClaimStockAdjustService],
  exports: [ClaimsService],
})
export class ClaimsModule {}
