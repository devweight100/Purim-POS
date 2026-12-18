import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { EventsModule } from '../events/events.module';
import { ServerControlModule } from '../server-control/server-control.module';
import { CustomerDisplayController } from './customer-display.controller';
import { CustomerDisplayService } from './customer-display.service';

@Module({
  imports: [PrismaModule, EventsModule, ServerControlModule],
  controllers: [CustomerDisplayController],
  providers: [CustomerDisplayService],
})
export class CustomerDisplayModule {}
