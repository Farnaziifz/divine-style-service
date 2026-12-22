import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Delete,
  Query,
  Req,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  IsInt,
  MaxLength,
  IsUUID,
} from 'class-validator';
import { SnappFinanceService } from './snapp-finance.service';

class FinanceSettingsDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  feePercent: number;
  @Type(() => Number) @IsInt() @Min(0) @Max(12) monthOffset: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(31) paymentDay: number;
  @IsBoolean() scheduleConfirmed: boolean;
}
class FinanceRecordDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  feePercent: number;
  @IsDateString() expectedAt: string;
  @IsOptional() @IsString() @MaxLength(200) reference?: string;
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}
class ReceiptDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(9999999999)
  amount: number;
  @IsDateString() receivedAt: string;
  @IsOptional() @IsString() @MaxLength(200) reference?: string;
  @IsUUID() idempotencyKey: string;
}
@Controller('admin/reports/snapp-finance')
@UseGuards(AuthGuard('jwt'))
export class SnappFinanceController {
  constructor(private readonly service: SnappFinanceService) {}
  private access(req: any, write = false) {
    if (req.user?.role === 'ADMIN') return;
    if (
      !write &&
      req.user?.role === 'OPERATOR' &&
      req.user?.permissions?.includes('REPORTS_VIEW')
    )
      return;
    throw new ForbiddenException();
  }
  @Get() report(
    @Req() req: any,
    @Query('year') year: string,
    @Query('month') month: string,
  ) {
    this.access(req);
    if (
      !/^\d+$/.test(year || '') ||
      !/^\d+$/.test(month || '') ||
      +year < 1300 ||
      +year > 1600 ||
      +month < 1 ||
      +month > 12
    )
      throw new BadRequestException('ماه شمسی نامعتبر است');
    return this.service.report(+year, +month);
  }
  @Get('settings') settings(@Req() req: any) {
    this.access(req);
    return this.service.settings();
  }
  @Patch('settings') saveSettings(
    @Req() req: any,
    @Body() dto: FinanceSettingsDto,
  ) {
    this.access(req, true);
    return this.service.saveSettings(dto);
  }
  @Patch(':sourceKey') update(
    @Req() req: any,
    @Param('sourceKey') key: string,
    @Body() dto: FinanceRecordDto,
  ) {
    this.access(req, true);
    return this.service.update(key, dto, req.user.id);
  }
  @Post(':sourceKey/receipts') receive(
    @Req() req: any,
    @Param('sourceKey') key: string,
    @Body() dto: ReceiptDto,
  ) {
    this.access(req, true);
    return this.service.receive(key, dto, req.user.id);
  }
  @Delete('receipts/:id') remove(@Req() req: any, @Param('id') id: string) {
    this.access(req, true);
    return this.service.removeReceipt(id);
  }
}
