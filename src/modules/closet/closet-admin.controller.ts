import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ClosetAdminService } from './closet-admin.service';
import {
  AdminClosetItemsQueryDto,
  AdminClosetUsersQueryDto,
  AdminOverviewQueryDto,
  UpdateClosetSettingsDto,
} from './dtos/admin.dto';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('Closet admin')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'))
@Controller('admin/closet')
export class ClosetAdminController {
  constructor(private readonly admin: ClosetAdminService) {}

  /** ADMIN یا OPERATOR دارای پرمیشن CLOSET_MANAGE */
  private assertAccess(req: any) {
    const u = req.user;
    const ok =
      u?.role === 'ADMIN' ||
      (u?.role === 'OPERATOR' &&
        Array.isArray(u.permissions) &&
        u.permissions.includes('CLOSET_MANAGE'));
    if (!ok) throw new ForbiddenException();
  }

  @Get('overview')
  @ApiOperation({ summary: 'داشبورد کمد دیجیتال و اپ' })
  overview(@Req() req: any, @Query() q: AdminOverviewQueryDto) {
    this.assertAccess(req);
    return this.admin.overview(q.days ?? 30);
  }

  @Get('items')
  items(@Req() req: any, @Query() q: AdminClosetItemsQueryDto) {
    this.assertAccess(req);
    return this.admin.listItems(q);
  }

  @Get('users')
  users(@Req() req: any, @Query() q: AdminClosetUsersQueryDto) {
    this.assertAccess(req);
    return this.admin.listUsers(q);
  }

  @Post('items/reprocess-failed')
  @ApiOperation({ summary: 'همهٔ عکس‌های ناموفق را دوباره به صف بده' })
  reprocessFailed(@Req() req: any) {
    this.assertAccess(req);
    return this.admin.reprocessFailed();
  }

  @Post('items/:id/reprocess')
  reprocess(@Req() req: any, @Param('id', uuid) id: string) {
    this.assertAccess(req);
    return this.admin.reprocess(id);
  }

  @Delete('items/:id')
  @ApiOperation({ summary: 'حذف لباس (مدیریت محتوا)' })
  remove(@Req() req: any, @Param('id', uuid) id: string) {
    this.assertAccess(req);
    return this.admin.removeItem(id);
  }

  @Get('settings')
  getSettings(@Req() req: any) {
    this.assertAccess(req);
    return this.admin.getSettings();
  }

  @Put('settings')
  updateSettings(@Req() req: any, @Body() dto: UpdateClosetSettingsDto) {
    this.assertAccess(req);
    return this.admin.updateSettings(dto);
  }
}
