import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { CustomerDisplayService } from './customer-display.service';

/** ?t=<display token> -> req.customerDisplay (the paired device), else 401. */
@Injectable()
export class DisplayTokenGuard implements CanActivate {
  constructor(private readonly service: CustomerDisplayService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    req.customerDisplay = await this.service.deviceForToken(req.query?.t);
    return true;
  }
}
