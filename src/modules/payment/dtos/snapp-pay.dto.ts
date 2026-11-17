import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';

export class UpdateSnappPaySettingsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ example: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  commissionType?: number;
}

export class CancelSnappPayDto {
  @ApiProperty({ description: 'Must be true — the admin confirmed this irreversible action' })
  @IsBoolean()
  confirm: boolean;

  @ApiPropertyOptional({ description: 'Put the order items back into stock (default true)' })
  @IsOptional()
  @IsBoolean()
  returnToStock?: boolean;
}

export class UpdateSnappPayItemDto {
  @ApiProperty()
  @IsUUID()
  orderItemId: string;

  @ApiProperty({ description: 'New quantity; 0 removes the item' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  quantity: number;
}

export class UpdateSnappPayOrderDto {
  @ApiProperty()
  @IsBoolean()
  confirm: boolean;

  @ApiPropertyOptional({ description: 'Put the removed quantities back into stock (default true)' })
  @IsOptional()
  @IsBoolean()
  returnToStock?: boolean;

  @ApiProperty({ type: [UpdateSnappPayItemDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => UpdateSnappPayItemDto)
  items: UpdateSnappPayItemDto[];
}
