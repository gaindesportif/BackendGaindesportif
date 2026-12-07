import { Transform } from 'class-transformer';
import { IsEmail, IsString, Matches, MaxLength, MinLength } from 'class-validator';

const infraPasswordMinLength = 6;
export const infraTokenPattern = /^[A-Za-z0-9_-]{43}$/;
const normalizeEmail = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class InfraRecoveryDto {
  @Transform(normalizeEmail)
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class InfraLoginDto extends InfraRecoveryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
}

export class InfraRegisterDto extends InfraRecoveryDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  displayName!: string;

  @IsString()
  @MinLength(infraPasswordMinLength)
  @MaxLength(128)
  password!: string;
}

export class InfraResetDto {
  @Matches(infraTokenPattern)
  token!: string;

  @IsString()
  @MinLength(infraPasswordMinLength)
  @MaxLength(128)
  newPassword!: string;
}
