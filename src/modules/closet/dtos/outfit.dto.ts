import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ClosetEntryStatus, ClosetSeason } from '@prisma/client';
import { MAX_OUTFIT_ITEMS, MIN_OUTFIT_ITEMS } from '../closet.constants';
import { toBoolean } from './helpers';
import { PaginationDto } from '../../shared/dtos/pagination.dto';

export class CreateOutfitDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  occasion?: string;

  @IsOptional()
  @IsArray()
  @IsEnum(ClosetSeason, { each: true })
  seasons?: ClosetSeason[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  /** ترتیب آرایه = ترتیب نمایش */
  @IsArray()
  @ArrayMinSize(MIN_OUTFIT_ITEMS)
  @ArrayMaxSize(MAX_OUTFIT_ITEMS)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  itemIds: string[];
}

export class UpdateOutfitDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  occasion?: string;

  @IsOptional()
  @IsArray()
  @IsEnum(ClosetSeason, { each: true })
  seasons?: ClosetSeason[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @IsOptional()
  @IsBoolean()
  isFavorite?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(MIN_OUTFIT_ITEMS)
  @ArrayMaxSize(MAX_OUTFIT_ITEMS)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  itemIds?: string[];
}

export class OutfitQueryDto extends PaginationDto {
  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean()
  favorite?: boolean;
}

export class CalendarQueryDto {
  /** YYYY-MM-DD */
  @IsDateString()
  from: string;

  /** YYYY-MM-DD */
  @IsDateString()
  to: string;
}

export class CreateCalendarEntryDto {
  /** YYYY-MM-DD */
  @IsDateString()
  date: string;

  @IsUUID('4')
  outfitId: string;

  @IsOptional()
  @IsEnum(ClosetEntryStatus)
  status?: ClosetEntryStatus;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}

export class UpdateCalendarEntryDto {
  @IsOptional()
  @IsEnum(ClosetEntryStatus)
  status?: ClosetEntryStatus;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}
