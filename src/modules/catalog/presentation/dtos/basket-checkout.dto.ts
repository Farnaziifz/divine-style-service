import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNumber, IsOptional, IsString, IsUUID, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class BasketCheckoutDto {
  @ApiPropertyOptional({ description: 'Sorted basket item IDs and quantities as displayed' })
  @IsOptional()
  @IsString()
  basketVersion?: string;

  @ApiProperty()
  @IsUUID()
  addressId: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  shippingMethodId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  discountCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  lang?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsIn(['ZARINPAL', 'ZIBAL', 'SNAPPPAY'])
  paymentProvider?: 'ZARINPAL' | 'ZIBAL' | 'SNAPPPAY';

  @ApiPropertyOptional({ description: 'مبلغ درخواستی برای اعمال از کیف‌پول (تومان)' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  walletAmount?: number;
}
