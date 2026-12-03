import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ClosetCategory, ClosetImageStatus } from '@prisma/client';
import { PaginationDto } from '../../shared/dtos/pagination.dto';
import { toBoolean } from './helpers';

export class AdminOverviewQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(7)
  @Max(180)
  days?: number = 30;
}

export class AdminClosetItemsQueryDto extends PaginationDto {
  @IsOptional()
  @IsUUID('4')
  userId?: string;

  @IsOptional()
  @IsEnum(ClosetImageStatus)
  status?: ClosetImageStatus;

  @IsOptional()
  @IsEnum(ClosetCategory)
  category?: ClosetCategory;
}

export class AdminClosetUsersQueryDto extends PaginationDto {}

export class UpdateClosetSettingsDto {
  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(10)
  @Max(5000)
  maxItemsPerUser?: number;

  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  aiTagging?: boolean;
}
