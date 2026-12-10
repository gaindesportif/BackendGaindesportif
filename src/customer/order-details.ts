import { BadRequestException } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import {
  IsDefined,
  IsIn,
  IsInt,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export const regions = [
  'Dakar',
  'Diourbel',
  'Fatick',
  'Kaffrine',
  'Kaolack',
  'Kédougou',
  'Kolda',
  'Louga',
  'Matam',
  'Saint-Louis',
  'Sédhiou',
  'Tambacounda',
  'Thiès',
  'Ziguinchor',
];

export class CustomerContactDto {
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsString()
  @MaxLength(35)
  phone?: string;

  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsIn(regions)
  region?: string;

  @ValidateIf((_, value: unknown) => value !== undefined)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  @Matches(/^[^<>\p{Cc}]+$/u)
  locality?: string;
}

export function normalizedContact(dto: CustomerContactDto) {
  if (dto.phone === undefined && dto.region === undefined && dto.locality === undefined) return {};
  const compact = dto.phone?.replace(/[\s().-]/g, '') ?? '';
  const phone = /^\d{9}$/.test(compact)
    ? '+221' + compact
    : compact.startsWith('00')
      ? '+' + compact.slice(2)
      : compact;
  if (!/^\+[1-9]\d{7,14}$/.test(phone) || (phone.startsWith('+221') && phone.length !== 13))
    throw new BadRequestException('Indiquez un numéro de téléphone valide.');
  if (!dto.region || !dto.locality)
    throw new BadRequestException('Renseignez la région et la localité.');
  return { phone, region: dto.region, locality: dto.locality };
}

class PrintPositionDto {
  @IsInt() @Min(25) @Max(75) x!: number;
  @IsInt() @Min(20) @Max(80) y!: number;
}
const flockingInkColors = ['blanc', 'noir', 'or', 'rouge', 'bleu', 'vert'] as const;
export class OrderFlockingDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(24)
  @Matches(/^(?=.*\p{L})[\p{L}\p{M} .'’\-]+$/u)
  name!: string;
  @IsString() @Matches(/^\d{1,2}$/) number!: string;
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsIn(flockingInkColors)
  inkColor?: (typeof flockingInkColors)[number];
  @IsDefined()
  @ValidateNested()
  @Type(() => PrintPositionDto)
  namePosition!: PrintPositionDto;
  @IsDefined()
  @ValidateNested()
  @Type(() => PrintPositionDto)
  numberPosition!: PrintPositionDto;
}

export type Fulfillment = 'delivery' | 'pickup';
export type OrderEdition = 'fan' | 'player';
export function nextTrackedStatus(status: string, fulfillment: Fulfillment) {
  if (status === 'prepared') return 'received';
  if (status === 'received') return 'preparing';
  if (status === 'preparing') return fulfillment === 'delivery' ? 'shipped' : 'ready';
  if (status === 'shipped' || status === 'ready') return 'delivered';
  return null;
}
