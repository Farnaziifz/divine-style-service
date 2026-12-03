import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ClosetItemsService } from './closet-items.service';
import { ClosetOutfitsService } from './closet-outfits.service';
import { ClosetCalendarService } from './closet-calendar.service';
import { ClosetStatsService } from './closet-stats.service';
import {
  ClosetItemQueryDto,
  CreateClosetItemDto,
  ImportFromOrdersDto,
  UpdateClosetItemDto,
} from './dtos/item.dto';
import {
  CalendarQueryDto,
  CreateCalendarEntryDto,
  CreateOutfitDto,
  OutfitQueryDto,
  UpdateCalendarEntryDto,
  UpdateOutfitDto,
} from './dtos/outfit.dto';
import { CLOSET_MAX_UPLOAD_BYTES } from './closet.constants';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('Closet')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'))
@Controller('closet')
export class ClosetController {
  constructor(
    private readonly items: ClosetItemsService,
    private readonly outfits: ClosetOutfitsService,
    private readonly calendar: ClosetCalendarService,
    private readonly stats: ClosetStatsService,
  ) {}

  // ---- Items ----------------------------------------------------------

  @Post('items')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'افزودن لباس به کمد (عکس + مشخصات)؛ پردازش عکس در پس‌زمینه' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: CLOSET_MAX_UPLOAD_BYTES, files: 1 } }),
  )
  createItem(
    @Req() req: any,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: CreateClosetItemDto,
  ) {
    return this.items.create(req.user.id, file, dto);
  }

  @Get('items')
  @ApiOperation({ summary: 'لیست لباس‌های کمد با فیلتر و مرتب‌سازی' })
  listItems(@Req() req: any, @Query() q: ClosetItemQueryDto) {
    return this.items.list(req.user.id, q);
  }

  @Get('items/:id')
  getItem(@Req() req: any, @Param('id', uuid) id: string) {
    return this.items.get(req.user.id, id);
  }

  @Patch('items/:id')
  updateItem(
    @Req() req: any,
    @Param('id', uuid) id: string,
    @Body() dto: UpdateClosetItemDto,
  ) {
    return this.items.update(req.user.id, id, dto);
  }

  @Delete('items/:id')
  deleteItem(@Req() req: any, @Param('id', uuid) id: string) {
    return this.items.remove(req.user.id, id);
  }

  @Post('items/:id/reprocess')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'پردازش مجدد عکس ناموفق' })
  reprocess(@Req() req: any, @Param('id', uuid) id: string) {
    return this.items.reprocess(req.user.id, id);
  }

  // ---- Import from Divine orders ----------------------------------------

  @Get('from-orders')
  @ApiOperation({ summary: 'لباس‌های خریداری‌شده از دیواین که هنوز در کمد نیستند' })
  importable(@Req() req: any) {
    return this.items.importableFromOrders(req.user.id);
  }

  @Post('from-orders')
  @ApiOperation({ summary: 'افزودن خریدهای دیواین به کمد' })
  importFromOrders(@Req() req: any, @Body() dto: ImportFromOrdersDto) {
    return this.items.importFromOrders(req.user.id, dto.orderItemIds);
  }

  // ---- Stats ------------------------------------------------------------

  @Get('stats')
  @ApiOperation({ summary: 'آمار کمد: ارزش، دسته‌ها، پرکاربردها، فراموش‌شده‌ها' })
  getStats(@Req() req: any) {
    return this.stats.forUser(req.user.id);
  }

  // ---- Outfits ----------------------------------------------------------

  @Post('outfits')
  createOutfit(@Req() req: any, @Body() dto: CreateOutfitDto) {
    return this.outfits.create(req.user.id, dto);
  }

  @Get('outfits')
  listOutfits(@Req() req: any, @Query() q: OutfitQueryDto) {
    return this.outfits.list(req.user.id, q);
  }

  @Get('outfits/:id')
  getOutfit(@Req() req: any, @Param('id', uuid) id: string) {
    return this.outfits.get(req.user.id, id);
  }

  @Patch('outfits/:id')
  updateOutfit(
    @Req() req: any,
    @Param('id', uuid) id: string,
    @Body() dto: UpdateOutfitDto,
  ) {
    return this.outfits.update(req.user.id, id, dto);
  }

  @Delete('outfits/:id')
  deleteOutfit(@Req() req: any, @Param('id', uuid) id: string) {
    return this.outfits.remove(req.user.id, id);
  }

  // ---- Style calendar -----------------------------------------------------

  @Get('calendar')
  @ApiOperation({ summary: 'برنامه‌های تقویم استایل در یک بازه (حداکثر ۶۲ روز)' })
  listCalendar(@Req() req: any, @Query() q: CalendarQueryDto) {
    return this.calendar.list(req.user.id, q);
  }

  @Post('calendar')
  createEntry(@Req() req: any, @Body() dto: CreateCalendarEntryDto) {
    return this.calendar.create(req.user.id, dto);
  }

  @Patch('calendar/:id')
  updateEntry(
    @Req() req: any,
    @Param('id', uuid) id: string,
    @Body() dto: UpdateCalendarEntryDto,
  ) {
    return this.calendar.update(req.user.id, id, dto);
  }

  @Delete('calendar/:id')
  deleteEntry(@Req() req: any, @Param('id', uuid) id: string) {
    return this.calendar.remove(req.user.id, id);
  }
}
