import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsString, Length, Matches, Max, Min } from 'class-validator';
import { phoneFormat } from './patient-identity.dto.js';

export class CreateUserDto {
  @ApiProperty({ example: 'Rajesh Varma', minLength: 2, maxLength: 100 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(2, 100)
  name: string;

  @ApiProperty({ description: 'Age in years', minimum: 0, maximum: 120 })
  @IsInt()
  @Min(0)
  @Max(120)
  age: number;

  @ApiProperty({ example: '9876543210' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Matches(phoneFormat)
  phone: string;
}

export class CheckPhoneQueryDto {
  @ApiProperty({ description: 'Mobile number to check in User collection', example: '9876543210' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 30)
  phone: string;
}

export class SearchUserQueryDto {
  @ApiProperty({ description: 'Patient ID or mobile number', example: '9876543210' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 40)
  identifier: string;
}
