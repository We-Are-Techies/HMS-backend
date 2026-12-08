import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MongoRepository } from 'typeorm';
import { ObjectId } from 'mongodb';
import {
  PatientRegistration,
  type Gender,
  type PatientTitle,
} from './entities/patient-registration.entity.js';
import { User } from './entities/user.entity.js';
import { CreatePatientRegistrationDto } from './dto/create-patient-registration.dto.js';
import { UpdatePatientRegistrationDto } from './dto/update-patient-registration.dto.js';
import { QueryPatientRegistrationDto } from './dto/query-patient-registration.dto.js';
import { UsersService } from './users.service.js';
import { RegistrationEventsService } from '../admin/registration-events.service.js';

export interface PatientMatch {
  userId: string;
  patientId: string;
  patientIdentity: {
    name: string;
    title?: PatientTitle;
    age: number;
    ageMonths?: number;
    gender?: Gender;
    phone?: string;
  };
  bodyMeasurements?: PatientRegistration['bodyMeasurements'];
  bloodPressureVitals?: PatientRegistration['bloodPressureVitals'];
  clinicName?: string;
}

const CLINIC_TIMEZONE = process.env.CLINIC_TIMEZONE || 'Asia/Kolkata';

function formatClinicTimestamp(date: Date): { date: string; time: string } {
  const dateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: CLINIC_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
  const timeStr = new Intl.DateTimeFormat('en-GB', {
    timeZone: CLINIC_TIMEZONE,
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
  return { date: dateStr, time: timeStr };
}

@Injectable()
export class PatientRegistrationsService {
  private readonly logger = new Logger(PatientRegistrationsService.name);

  constructor(
    @InjectRepository(PatientRegistration)
    private readonly registrationRepo: MongoRepository<PatientRegistration>,
    private readonly usersService: UsersService,
    @Optional()
    private readonly registrationEventsService?: RegistrationEventsService,
  ) {}

  private parseObjectId(id: string): ObjectId {
    if (!ObjectId.isValid(id)) {
      throw new BadRequestException(
        `Invalid registration ID format: "${id}". Must be a valid 24-character hexadecimal ObjectId.`,
      );
    }
    return new ObjectId(id);
  }

  async create(
    createDto: CreatePatientRegistrationDto,
    existingPatientId?: string,
  ): Promise<PatientRegistration> {
    const normalizedPhone = this.usersService.validatePhone(
      createDto.patientIdentity.phone,
    );

    let user: User;
    const explicitUserOrPatientRef = createDto.userId ?? existingPatientId;

    if (explicitUserOrPatientRef) {
      user = await this.usersService.findOrFailByIdentifier(
        explicitUserOrPatientRef,
      );

      if (normalizedPhone !== user.phone) {
        const phoneOwner = await this.usersService.findByPhone(normalizedPhone);
        if (phoneOwner && !phoneOwner._id.equals(user._id)) {
          throw new ConflictException(
            'This mobile number is already registered to another patient.',
          );
        }
      }

      user = await this.usersService.syncUserBasics(user, {
        name: createDto.patientIdentity.name,
        age: createDto.patientIdentity.age,
        phone: normalizedPhone,
      });
    } else {
      const existingUsersByPhone = await this.usersService.findAllByPhone(normalizedPhone);
      if (existingUsersByPhone.length > 0 && !createDto.allowDuplicatePhone) {
        const primaryExisting = existingUsersByPhone[0];
        if (createDto.useExistingUser) {
          user = await this.usersService.syncUserBasics(primaryExisting, {
            name: createDto.patientIdentity.name,
            age: createDto.patientIdentity.age,
            phone: normalizedPhone,
          });
        } else {
          const matches = await Promise.all(
            existingUsersByPhone.map(async (existingUser) => ({
              user: this.usersService.toUserSummary(existingUser),
              latestRegistration:
                await this.usersService.getLatestRegistrationForUser(existingUser),
            })),
          );
          throw new ConflictException({
            message: 'This mobile number is already registered.',
            code: 'MOBILE_ALREADY_REGISTERED',
            existingUser: matches[0].user,
            latestRegistration: matches[0].latestRegistration,
            matches,
          });
        }
      } else {
        user = await this.usersService.createUser({
          name: createDto.patientIdentity.name,
          age: createDto.patientIdentity.age,
          phone: normalizedPhone,
          allowDuplicatePhone: Boolean(createDto.allowDuplicatePhone),
        });
      }
    }

    const id = new ObjectId();

    // Server-side audit timestamp generation in clinic timezone (not trusted from client)
    const { date: dateStr, time: timeStr } = formatClinicTimestamp(new Date());

    const registration = this.registrationRepo.create({
      _id: id,
      userId: user._id,
      patientId: user.patientId,
      clinicName: createDto.clinicName ?? 'Varma Nursing Home',
      language: createDto.language ?? 'en',
      patientIdentity: {
        name: createDto.patientIdentity.name,
        title: createDto.patientIdentity.title,
        age: createDto.patientIdentity.age,
        ageMonths: createDto.patientIdentity.ageMonths,
        gender: createDto.patientIdentity.gender,
        phone: user.phone,
      },
      bodyMeasurements: {
        height: createDto.bodyMeasurements?.height,
        weight: createDto.bodyMeasurements?.weight,
      },
      bloodPressureVitals: {
        systolic: createDto.bloodPressureVitals?.systolic,
        diastolic: createDto.bloodPressureVitals?.diastolic,
      },
      registrationTimestamp: {
        date: dateStr,
        time: timeStr,
      },
    });

    const saved = await this.registrationRepo.save(registration);
    this.registrationEventsService?.emitRegistration(
      saved,
      Boolean(explicitUserOrPatientRef || createDto.useExistingUser),
    );
    this.logger.log(
      `Patient registration created successfully with ID: ${saved._id.toString()} (User: ${user._id.toHexString()})`,
    );
    return saved;
  }

  async lookup(identifier: string): Promise<PatientMatch[]> {
    const users = await this.usersService.searchByIdentifier(identifier);
    if (users.length === 0) return [];

    return Promise.all(
      users.map(async (user) => {
        const latest = await this.usersService.getLatestRegistrationForUser(user);
        return {
          userId: user._id.toHexString(),
          patientId: user.patientId,
          patientIdentity: {
            name: latest?.patientIdentity?.name ?? user.name,
            title: latest?.patientIdentity?.title,
            age: latest?.patientIdentity?.age ?? user.age,
            ageMonths: latest?.patientIdentity?.ageMonths,
            gender: latest?.patientIdentity?.gender,
            phone: user.phone,
          },
          bodyMeasurements: latest?.bodyMeasurements,
          bloodPressureVitals: latest?.bloodPressureVitals,
          clinicName: latest?.clinicName,
        };
      }),
    );
  }

  async findAll(query: QueryPatientRegistrationDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 10));
    const skip = (page - 1) * limit;

    const [items, total] = await this.registrationRepo.findAndCount({
      skip,
      take: limit,
      order: { createdAt: 'DESC' },
    });

    return {
      statusCode: 200,
      data: items,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async findOne(id: string): Promise<PatientRegistration> {
    const objectId = this.parseObjectId(id);
    const registration = await this.registrationRepo.findOne({
      where: { _id: objectId } as any,
    });

    if (!registration) {
      throw new NotFoundException(
        `Patient registration with ID "${id}" was not found.`,
      );
    }

    return registration;
  }

  async update(
    id: string,
    updateDto: UpdatePatientRegistrationDto,
  ): Promise<PatientRegistration> {
    const existingRecord = await this.findOne(id);
    const userRef =
      existingRecord.userId?.toHexString() ??
      (existingRecord.patientId != null ? String(existingRecord.patientId) : undefined);
    const existingUser = userRef ? await this.usersService.findByIdOrPatientId(userRef) : null;

    let normalizedPhone: string | undefined;
    if (updateDto.patientIdentity?.phone !== undefined) {
      normalizedPhone = this.usersService.validatePhone(updateDto.patientIdentity.phone);
      if (existingUser && normalizedPhone !== existingUser.phone) {
        const phoneOwner = await this.usersService.findByPhone(normalizedPhone);
        if (phoneOwner && !phoneOwner._id.equals(existingUser._id)) {
          throw new ConflictException(
            'This mobile number is already registered to another patient.',
          );
        }
      }
      updateDto.patientIdentity.phone = normalizedPhone;
    }

    if (existingUser) {
      await this.usersService.syncUserBasics(existingUser, {
        name: updateDto.patientIdentity?.name,
        age: updateDto.patientIdentity?.age,
        phone: normalizedPhone,
      });
    }

    // Never overwrite existing patient_details record; insert a new record preserving old history
    const now = new Date();
    const newRecord = this.registrationRepo.create({
      _id: new ObjectId(),
      userId: existingUser?._id ?? existingRecord.userId,
      patientId: existingUser?.patientId ?? existingRecord.patientId,
      clinicName: updateDto.clinicName ?? existingRecord.clinicName ?? 'Varma Nursing Home',
      language: updateDto.language ?? existingRecord.language ?? 'en',
      patientIdentity: {
        name: updateDto.patientIdentity?.name ?? existingRecord.patientIdentity.name,
        title: updateDto.patientIdentity?.title ?? existingRecord.patientIdentity.title,
        age: updateDto.patientIdentity?.age ?? existingRecord.patientIdentity.age,
        ageMonths: updateDto.patientIdentity?.ageMonths ?? existingRecord.patientIdentity.ageMonths,
        gender: updateDto.patientIdentity?.gender ?? existingRecord.patientIdentity.gender,
        phone: updateDto.patientIdentity?.phone ?? existingRecord.patientIdentity.phone,
      },
      bodyMeasurements: {
        height: updateDto.bodyMeasurements?.height ?? existingRecord.bodyMeasurements?.height,
        weight: updateDto.bodyMeasurements?.weight ?? existingRecord.bodyMeasurements?.weight,
      },
      bloodPressureVitals: {
        systolic:
          updateDto.bloodPressureVitals?.systolic ?? existingRecord.bloodPressureVitals?.systolic,
        diastolic:
          updateDto.bloodPressureVitals?.diastolic ?? existingRecord.bloodPressureVitals?.diastolic,
      },
      registrationTimestamp: formatClinicTimestamp(now),
    });

    const inserted = await this.registrationRepo.save(newRecord);
    this.registrationEventsService?.emitRegistration(inserted, true);
    this.logger.log(
      `Inserted new patient_details record ${inserted._id.toHexString()} from existing record ${id} (existing record preserved)`,
    );
    return inserted;
  }

  async remove(
    id: string,
  ): Promise<{ success: boolean; message: string; deletedId: string }> {
    const registration = await this.findOne(id);
    await this.registrationRepo.remove(registration);
    this.logger.log(`Patient registration with ID ${id} deleted successfully`);

    return {
      success: true,
      message: `Patient registration with ID "${id}" has been deleted successfully.`,
      deletedId: id,
    };
  }
}
