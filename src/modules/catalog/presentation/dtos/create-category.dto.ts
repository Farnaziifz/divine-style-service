import {
  IsInt,
  IsArray,
  MaxLength,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { Transform } from 'class-transformer';

export class CreateCategoryDto {
  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  title: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ description: 'عنوان H1 صفحهٔ دسته‌بندی' })
  @IsOptional()
  @IsString()
  @MaxLength(180)
  seoHeading?: string;

  @ApiPropertyOptional({ description: 'راهنمای انتخاب و خرید، به صورت متن ساده' })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  buyingGuide?: string;

  @ApiPropertyOptional({ description: 'اسلاگ مقاله‌های مرتبط، جداشده با کاما' })
  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.split(',').map((slug: string) => slug.trim()).filter(Boolean) : value)
  @IsArray()
  @IsString({ each: true })
  relatedArticleSlugs?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  parentId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  image?: string;

  @ApiProperty({ description: 'شروع بازهٔ کد محصولات این دسته‌بندی (مثلاً ۲۰۰)' })
  @IsNotEmpty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  codeStart: number;

  @ApiPropertyOptional({ description: 'ضریب سود این دسته‌بندی (پیش‌فرض ۱)' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  profitMultiplier?: number;
}
