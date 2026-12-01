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
  patientId: number | string;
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
      });
    } else {
      const existingByPhone = await this.usersService.findByPhone(normalizedPhone);
      if (existingByPhone) {
        if (createDto.useExistingUser) {
          user = await this.usersService.syncUserBasics(existingByPhone, {
            name: createDto.patientIdentity.name,
            age: createDto.patientIdentity.age,
          });
        } else {
          const latestRegistration =
            await this.usersService.getLatestRegistrationForUser(existingByPhone);
          throw new ConflictException({
            message: 'This mobile number is already registered.',
            code: 'MOBILE_ALREADY_REGISTERED',
            existingUser: this.usersService.toUserSummary(existingByPhone),
            latestRegistration,
          });
        }
      } else {
        user = await this.usersService.createUser({
          name: createDto.patientIdentity.name,
          age: createDto.patientIdentity.age,
          phone: normalizedPhone,
        });
      }
    }

    const id = new ObjectId();

    // Server-side audit timestamp generation (not trusted from client)
    const now = new Date();
    const dateStr = now.toISOString().slice(0, 10); // YYYY-MM-DD
    const timeStr = now.toTimeString().slice(0, 8); // HH:MM:SS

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
    const registration = await this.findOne(id);

    if (updateDto.patientIdentity) {
      const phone = updateDto.patientIdentity.phone;
      if (phone !== undefined) {
        updateDto.patientIdentity.phone = this.usersService.validatePhone(phone);
      }
      Object.assign(registration.patientIdentity, updateDto.patientIdentity);
    }

    if (updateDto.clinicName !== undefined) registration.clinicName = updateDto.clinicName;
    if (updateDto.language !== undefined) registration.language = updateDto.language;

    if (updateDto.bodyMeasurements) {
      registration.bodyMeasurements ??= {};
      Object.assign(registration.bodyMeasurements, updateDto.bodyMeasurements);
    }

    if (updateDto.bloodPressureVitals) {
      registration.bloodPressureVitals ??= {};
      Object.assign(
        registration.bloodPressureVitals,
        updateDto.bloodPressureVitals,
      );
    }

    const updated = await this.registrationRepo.save(registration);
    this.logger.log(`Patient registration with ID ${id} updated successfully`);
    return updated;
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
