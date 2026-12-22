import { Module } from '@nestjs/common';
import { SnappSearchController } from './snapp-search.controller';
import { SnappSearchService } from './snapp-search.service';

@Module({
  controllers: [SnappSearchController],
  providers: [SnappSearchService],
})
export class SnappSearchModule {}
