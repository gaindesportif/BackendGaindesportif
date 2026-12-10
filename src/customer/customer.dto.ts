import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsBoolean,
  IsEmail,
  IsInt,
  IsIn,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
  IsObject,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  CustomerContactDto,
  OrderFlockingDto,
  type Fulfillment,
  type OrderEdition,
} from './order-details';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const email = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;
export class CustomerLoginDto {
  @Transform(email) @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(1) @MaxLength(128) password!: string;
}
const CUSTOMER_PASSWORD_MIN_LENGTH = 6;

export class RegisterCustomerDto extends CustomerContactDto {
  @Transform(email) @IsEmail() @MaxLength(254) email!: string;
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  @Matches(/^[^<>\p{Cc}]+$/u)
  displayName!: string;
  @IsString() @MinLength(CUSTOMER_PASSWORD_MIN_LENGTH) @MaxLength(128) password!: string;
  @IsBoolean() @Equals(true) consent!: boolean;
}
export class CustomerPasswordDto {
  @IsString() @MinLength(1) @MaxLength(128) currentPassword!: string;
  @IsString() @MinLength(CUSTOMER_PASSWORD_MIN_LENGTH) @MaxLength(128) newPassword!: string;
}
export class CustomerForgotDto {
  @Transform(email) @IsEmail() @MaxLength(254) email!: string;
}
export class CustomerTokenDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{43}$/) token!: string;
}
export class CustomerResetDto extends CustomerTokenDto {
  @IsString() @MinLength(CUSTOMER_PASSWORD_MIN_LENGTH) @MaxLength(128) newPassword!: string;
}
export class CustomerRequestStatusDto {
  @IsIn(['received', 'preparing', 'ready', 'shipped', 'delivered', 'cancelled']) status!:
    'received' | 'preparing' | 'ready' | 'shipped' | 'delivered' | 'cancelled';
  @IsInt() @Min(0) version!: number;
  @IsBoolean() @Equals(true) confirmed!: boolean;
}
export class CustomerProfileDto extends CustomerContactDto {
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  @Matches(/^[^<>\p{Cc}]+$/u)
  displayName!: string;
}
export class DeleteCustomerDto {
  @IsString() @MinLength(1) @MaxLength(128) password!: string;
}
export class MergeWishlistDto {
  @IsArray() @ArrayMaxSize(100) @ArrayUnique() @IsUUID('4', { each: true }) productIds!: string[];
}
export class RecordProductViewDto {
  @IsUUID('4') productId!: string;
}
export class CustomerHistorySettingsDto {
  @IsBoolean() enabled!: boolean;
}

export class CustomerPreparedRequestDto {
  @IsUUID('4') productId!: string;
  @IsUUID('4') requestKey!: string;
  @IsInt() @Min(1) @Max(99) quantity!: number;
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  withFlocking?: boolean;
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  size?: string;
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  color?: string;
}

export class CustomerCheckoutDto extends CustomerPreparedRequestDto {
  @IsIn(['delivery', 'pickup']) fulfillment!: Fulfillment;
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsIn(['fan', 'player'])
  edition?: OrderEdition;
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsInt()
  @Min(2)
  @Max(12)
  age?: number;
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => OrderFlockingDto)
  flocking?: OrderFlockingDto;
}

export class ProductReviewDto {
  @IsUUID('4') productId!: string;
  @IsInt() @Min(1) @Max(5) rating!: number;
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  @Matches(/^[^<>]*$/)
  comment!: string;
}
