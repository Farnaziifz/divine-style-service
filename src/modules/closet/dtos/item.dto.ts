import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ClosetCategory, ClosetImageStatus, ClosetSeason } from '@prisma/client';
import {
  CLOSET_COLORS,
  MAX_COLORS_PER_ITEM,
  MAX_OCCASIONS_PER_ITEM,
} from '../closet.constants';
import { toBoolean, toStringArray } from './helpers';
import { PaginationDto } from '../../shared/dtos/pagination.dto';

/** فیلدهای مشترک ساخت و ویرایش لباس. در multipart همه‌چیز string می‌آید، پس Transform لازم است. */
export class ClosetItemFieldsDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsEnum(ClosetCategory)
  category?: ClosetCategory;

  @IsOptional()
  @Transform(({ value }) => toStringArray(value))
  @IsArray()
  @ArrayMaxSize(MAX_COLORS_PER_ITEM)
  @IsIn(CLOSET_COLORS as unknown as string[], { each: true })
  colors?: string[];

  @IsOptional()
  @Transform(({ value }) => toStringArray(value))
  @IsArray()
  @IsEnum(ClosetSeason, { each: true })
  seasons?: ClosetSeason[];

  @IsOptional()
  @Transform(({ value }) => toStringArray(value))
  @IsArray()
  @ArrayMaxSize(MAX_OCCASIONS_PER_ITEM)
  @IsString({ each: true })
  @MaxLength(30, { each: true })
  occasions?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(60)
  brand?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  size?: string;

  /** تومان */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2_000_000_000)
  purchasePrice?: number;

  @IsOptional()
  @IsDateString()
  purchasedAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class CreateClosetItemDto extends ClosetItemFieldsDto {}

export class UpdateClosetItemDto extends ClosetItemFieldsDto {
  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  isFavorite?: boolean;
}

export const CLOSET_SORTS = [
  'newest',
  'oldest',
  'mostWorn',
  'leastWorn',
  'priceHigh',
] as const;
export type ClosetSort = (typeof CLOSET_SORTS)[number];

export class ClosetItemQueryDto extends PaginationDto {
  @IsOptional()
  @IsEnum(ClosetCategory)
  category?: ClosetCategory;

  @IsOptional()
  @IsIn(CLOSET_COLORS as unknown as string[])
  color?: string;

  @IsOptional()
  @IsEnum(ClosetSeason)
  season?: ClosetSeason;

  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  favorite?: boolean;

  /** فقط لباس‌هایی که هنوز پوشیده نشده‌اند */
  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  unworn?: boolean;

  @IsOptional()
  @IsEnum(ClosetImageStatus)
  status?: ClosetImageStatus;

  @IsOptional()
  @IsIn(CLOSET_SORTS as unknown as string[])
  sort?: ClosetSort;
}

export class ImportFromOrdersDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  orderItemIds: string[];
}
