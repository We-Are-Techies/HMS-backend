import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  Length,
  MinLength,
  ValidateIf,
} from 'class-validator';

export class AdminProfileDto {
  @ApiProperty({ example: '673ee85fa9123b456c789012' })
  id: string;

  @ApiProperty({ example: 'Varma Admin' })
  name: string;

  @ApiProperty({ example: 'admin@varmanursinghome.com' })
  email: string;

  @ApiProperty({ example: 'admin' })
  role: string;

  @ApiProperty({ example: 'Varma Nursing Home' })
  clinicName: string;

  @ApiProperty({ example: '2026-11-21T14:00:00.000Z' })
  createdAt: Date;
}

export class UpdateAdminProfileDto {
  @ApiPropertyOptional({ example: 'admin@varmanursinghome.com' })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsOptional()
  @IsEmail({}, { message: 'Please provide a valid email address' })
  email?: string;

  @ApiPropertyOptional({
    example: 'NewSecurePassword123',
    description: 'Optional new password (min 6 characters). Leave omitted/empty to keep current password.',
  })
  @Transform(({ value }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value,
  )
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @MinLength(6, { message: 'Password must be at least 6 characters long' })
  password?: string;

  @ApiPropertyOptional({ example: 'Varma Nursing Home' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString()
  @Length(2, 120, { message: 'Clinic name must be between 2 and 120 characters' })
  clinicName?: string;
}
