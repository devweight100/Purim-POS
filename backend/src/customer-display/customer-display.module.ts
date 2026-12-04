import { Module } from '@nestjs/common';
import { EventsModule } from '../events/events.module';
import { CustomerDisplayController } from './customer-display.controller';
import { CustomerDisplayFilesController } from './customer-display-files.controller';
import { CustomerDisplayService } from './customer-display.service';

@Module({
  imports: [EventsModule],
  controllers: [CustomerDisplayController, CustomerDisplayFilesController],
  providers: [CustomerDisplayService],
})
export class CustomerDisplayModule {}
