import { Module } from '@nestjs/common';
import { SnappFinanceService } from './snapp-finance.service';
import { SnappFinanceController } from './snapp-finance.controller';
@Module({
  providers: [SnappFinanceService],
  controllers: [SnappFinanceController],
  exports: [SnappFinanceService],
})
export class SnappFinanceModule {}
