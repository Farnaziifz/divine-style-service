import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { ClosetController } from './closet.controller';
import { ClosetAdminController } from './closet-admin.controller';
import { ClosetItemsService } from './closet-items.service';
import { ClosetOutfitsService } from './closet-outfits.service';
import { ClosetCalendarService } from './closet-calendar.service';
import { ClosetStatsService } from './closet-stats.service';
import { ClosetAdminService } from './closet-admin.service';
import { ClosetSettingsService } from './closet-settings.service';
import { ClosetImageService } from './closet-image.service';
import { ClosetImageProcessor } from './closet-image.processor';
import { ClosetAiTaggingService } from './closet-ai-tagging.service';

@Module({
  imports: [SharedModule],
  controllers: [ClosetController, ClosetAdminController],
  providers: [
    ClosetItemsService,
    ClosetOutfitsService,
    ClosetCalendarService,
    ClosetStatsService,
    ClosetAdminService,
    ClosetSettingsService,
    ClosetImageService,
    ClosetImageProcessor,
    ClosetAiTaggingService,
  ],
})
export class ClosetModule {}
