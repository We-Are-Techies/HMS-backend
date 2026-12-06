import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsMongoId,
  IsObject,
  IsString,
  Length,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PatientIdentityDto } from './patient-identity.dto.js';
import { BodyMeasurementsDto } from './body-measurements.dto.js';
import { BloodPressureVitalsDto } from './blood-pressure-vitals.dto.js';

export class CreatePatientRegistrationDto {
  @ApiPropertyOptional({ example: 'Varma Nursing Home' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Length(1, 120)
  clinicName?: string;

  @ApiPropertyOptional({ enum: ['en', 'ta'] })
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['en', 'ta'])
  language?: 'en' | 'ta';

  @ApiPropertyOptional({
    description: 'Optional existing User ObjectId to link this registration to',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsMongoId()
  userId?: string;

  @ApiPropertyOptional({
    description: 'Explicitly allow linking to an existing user with the same mobile number',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  useExistingUser?: boolean;

  @ApiPropertyOptional({
    description: 'Explicitly allow creating a new patient profile with an already-registered mobile number',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  allowDuplicatePhone?: boolean;

  @ApiProperty({ type: PatientIdentityDto })
  @IsObject()
  @ValidateNested()
  @Type(() => PatientIdentityDto)
  patientIdentity: PatientIdentityDto;

  @ApiPropertyOptional({ type: BodyMeasurementsDto })
  @ValidateIf((_, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => BodyMeasurementsDto)
  bodyMeasurements?: BodyMeasurementsDto;

  @ApiPropertyOptional({ type: BloodPressureVitalsDto })
  @ValidateIf((_, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => BloodPressureVitalsDto)
  bloodPressureVitals?: BloodPressureVitalsDto;
}

export class CreateConsultationDto extends CreatePatientRegistrationDto {
  @ApiProperty({ example: 'YHS00001' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 64)
  patientId: string;
}

export class LookupPatientDto {
  @ApiProperty({ description: 'Patient ID or telephone number' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 40)
  identifier: string;
}
