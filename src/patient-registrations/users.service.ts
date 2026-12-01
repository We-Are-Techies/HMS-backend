import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ObjectId } from 'mongodb';
import { MongoRepository } from 'typeorm';
import { normalizePhone, phoneFormat } from './dto/patient-identity.dto.js';
import { PatientIdCounter } from './entities/patient-id-counter.entity.js';
import {
  PatientRegistration,
  type Gender,
  type PatientTitle,
} from './entities/patient-registration.entity.js';
import { User } from './entities/user.entity.js';
import { UserRecord } from './entities/user-record.entity.js';

export interface UserSummary {
  _id: string;
  name: string;
  age: number;
  phone: string;
  patientId: number | string;
}

export interface CheckPhoneResult {
  exists: boolean;
  user?: UserSummary;
  latestRegistration?: PatientRegistration | null;
}

@Injectable()
export class UsersService implements OnModuleInit {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepo: MongoRepository<User>,
    @InjectRepository(PatientIdCounter)
    private readonly patientIdCounter: MongoRepository<PatientIdCounter>,
    @InjectRepository(PatientRegistration)
    private readonly registrationRepo: MongoRepository<PatientRegistration>,
    @InjectRepository(UserRecord)
    private readonly userRecordRepo: MongoRepository<UserRecord>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.backfillLegacyUsers();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Skipping legacy user backfill: ${message}`);
    }
  }

  private async backfillLegacyUsers(): Promise<void> {
    if (!this.registrationRepo || !this.userRepo) return;

    const unlinked = await this.registrationRepo.find({
      where: { userId: { $exists: false } } as any,
      order: { createdAt: 'ASC', _id: 'ASC' },
    });

    for (const reg of unlinked) {
      const rawPhone = reg.patientIdentity?.phone;
      if (!rawPhone) continue;
      const normalized = normalizePhone(rawPhone);
      if (!/^\d{7,15}$/.test(normalized)) continue;

      let user = await this.userRepo.findOne({ where: { phone: normalized } as any });
      if (!user) {
        const patientId = reg.patientId ?? (await this.allocatePatientId());
        user = this.userRepo.create({
          _id: new ObjectId(),
          name: reg.patientIdentity.name,
          age: reg.patientIdentity.age,
          phone: normalized,
          patientId,
        });
        user = await this.userRepo.save(user);
      }

      reg.userId = user._id;
      if (reg.patientId === undefined) {
        reg.patientId = user.patientId;
      }
      await this.registrationRepo.save(reg);
    }
  }

  async allocatePatientId(): Promise<string> {
    const counter = await this.patientIdCounter.findOneAndUpdate(
      { _id: 'varm_patient' },
      [{ $set: { lastIssued: { $add: [{ $ifNull: ['$lastIssued', 0] }, 1] } } }],
      { upsert: true, returnDocument: 'after' },
    );
    const seq: unknown = counter?.lastIssued;
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) {
      throw new ServiceUnavailableException('Could not allocate a patient ID');
    }
    return `VARM${String(seq).padStart(6, '0')}`;
  }

  validatePhone(phone: string): string {
    const normalized = normalizePhone(phone);
    if (!phoneFormat.test(phone) || !/^\d{7,15}$/.test(normalized)) {
      throw new BadRequestException('Enter a valid telephone number');
    }
    return normalized;
  }

  toUserSummary(user: User): UserSummary {
    return {
      _id: user._id.toHexString(),
      name: user.name,
      age: user.age,
      phone: user.phone,
      patientId: user.patientId,
    };
  }

  async findByPhone(phone: string): Promise<User | null> {
    const trimmed = phone.trim();
    if (!trimmed) return null;
    const normalized = normalizePhone(trimmed);
    if (!/^\d{7,15}$/.test(normalized)) return null;

    const existingUser = await this.userRepo.findOne({
      where: { phone: normalized } as any,
    });
    if (existingUser) return existingUser;

    // Fallback check on legacy registrations without a User record yet
    const legacyReg = await this.registrationRepo.findOne({
      where: { 'patientIdentity.phone': normalized } as any,
      order: { createdAt: 'DESC', _id: 'DESC' },
    });
    if (!legacyReg) return null;

    return this.syncUserFromLegacyRegistration(legacyReg, normalized);
  }

  private async syncUserFromLegacyRegistration(
    reg: PatientRegistration,
    normalizedPhone: string,
  ): Promise<User> {
    const patientId = reg.patientId ?? (await this.allocatePatientId());
    const user = this.userRepo.create({
      _id: new ObjectId(),
      name: reg.patientIdentity.name,
      age: reg.patientIdentity.age,
      phone: normalizedPhone,
      patientId,
    });
    const savedUser = await this.saveUserSafely(user);
    reg.userId = savedUser._id;
    reg.patientId = savedUser.patientId;
    await this.registrationRepo.save(reg);
    return savedUser;
  }

  private async saveUserSafely(user: User): Promise<User> {
    try {
      return await this.userRepo.save(user);
    } catch (error: any) {
      if (error?.code === 11000) {
        const existing = await this.userRepo.findOne({
          where: { phone: user.phone } as any,
        });
        if (existing) {
          throw new ConflictException({
            message: 'This mobile number is already registered.',
            code: 'MOBILE_ALREADY_REGISTERED',
            existingUser: this.toUserSummary(existing),
          });
        }
        throw new ConflictException('A user with this Patient ID already exists.');
      }
      throw error;
    }
  }

  async findByIdOrPatientId(identifier: string): Promise<User | null> {
    const trimmed = identifier.trim();
    if (!trimmed) return null;

    if (ObjectId.isValid(trimmed)) {
      const objectId = new ObjectId(trimmed);
      const byObjectId = await this.userRepo.findOne({
        where: { $or: [{ _id: objectId }, { patientId: trimmed.toLowerCase() }] } as any,
      });
      if (byObjectId) return byObjectId;
    }

    const numericId = /^\d+$/.test(trimmed) ? Number(trimmed) : undefined;
    if (numericId !== undefined && Number.isSafeInteger(numericId)) {
      const byNumeric = await this.userRepo.findOne({
        where: { $or: [{ patientId: numericId }, { patientId: trimmed }] } as any,
      });
      if (byNumeric) return byNumeric;
    }

    const upperId = trimmed.toUpperCase();
    const byString = await this.userRepo.findOne({
      where:
        upperId !== trimmed
          ? ({ $or: [{ patientId: trimmed }, { patientId: upperId }] } as any)
          : ({ patientId: trimmed } as any),
    });
    if (byString) return byString;

    // Fallback check on legacy registrations
    const legacyConditions: Record<string, unknown>[] = [{ patientId: trimmed }];
    if (upperId !== trimmed) {
      legacyConditions.push({ patientId: upperId });
    }
    if (ObjectId.isValid(trimmed)) {
      legacyConditions.push({ _id: new ObjectId(trimmed) });
    }
    if (numericId !== undefined && Number.isSafeInteger(numericId)) {
      legacyConditions.push({ patientId: numericId });
    }

    const legacyReg = await this.registrationRepo.findOne({
      where: { $or: legacyConditions } as any,
      order: { createdAt: 'DESC', _id: 'DESC' },
    });
    if (!legacyReg || !legacyReg.patientIdentity?.phone) return null;

    const normalized = normalizePhone(legacyReg.patientIdentity.phone);
    const existingByPhone = await this.userRepo.findOne({
      where: { phone: normalized } as any,
    });
    if (existingByPhone) return existingByPhone;

    return this.syncUserFromLegacyRegistration(legacyReg, normalized);
  }

  async searchByIdentifier(identifier: string): Promise<User[]> {
    const trimmed = identifier.trim();
    if (!trimmed) return [];

    const matches = new Map<string, User>();
    const byId = await this.findByIdOrPatientId(trimmed);
    if (byId) {
      matches.set(byId._id.toHexString(), byId);
    }

    const byPhone = await this.findByPhone(trimmed);
    if (byPhone) {
      matches.set(byPhone._id.toHexString(), byPhone);
    }

    return [...matches.values()];
  }

  async getLatestRegistrationForUser(user: User): Promise<PatientRegistration | null> {
    const reg = await this.registrationRepo.findOne({
      where: {
        $or: [{ userId: user._id }, { patientId: user.patientId }],
      } as any,
      order: { createdAt: 'DESC', _id: 'DESC' },
    });
    return reg ?? null;
  }

  async checkPhone(phone: string): Promise<CheckPhoneResult> {
    const user = await this.findByPhone(phone);
    if (!user) {
      return { exists: false };
    }
    const latestRegistration = await this.getLatestRegistrationForUser(user);
    return {
      exists: true,
      user: this.toUserSummary(user),
      latestRegistration,
    };
  }

  async createUser(input: {
    name: string;
    age: number;
    phone: string;
    patientId?: number | string;
  }): Promise<User> {
    const normalizedPhone = this.validatePhone(input.phone);
    const existing = await this.findByPhone(normalizedPhone);
    if (existing) {
      throw new ConflictException({
        message: 'This mobile number is already registered.',
        code: 'MOBILE_ALREADY_REGISTERED',
        existingUser: this.toUserSummary(existing),
      });
    }

    const patientId = input.patientId ?? (await this.allocatePatientId());
    const user = this.userRepo.create({
      _id: new ObjectId(),
      name: input.name.trim(),
      age: input.age,
      phone: normalizedPhone,
      patientId,
    });

    const saved = await this.saveUserSafely(user);
    this.logger.log(`User created with ID: ${saved._id.toHexString()} (patientId: ${saved.patientId})`);
    return saved;
  }

  async findOrFailByIdentifier(identifier: string): Promise<User> {
    const user = await this.findByIdOrPatientId(identifier);
    if (!user) {
      throw new NotFoundException('Patient user profile not found.');
    }
    return user;
  }

  async syncUserBasics(
    user: User,
    updates: { name?: string; age?: number; phone?: string },
  ): Promise<User> {
    let dirty = false;
    if (updates.name && updates.name.trim() && updates.name.trim() !== user.name) {
      user.name = updates.name.trim();
      dirty = true;
    }
    if (typeof updates.age === 'number' && !Number.isNaN(updates.age) && updates.age !== user.age) {
      user.age = updates.age;
      dirty = true;
    }
    if (updates.phone && updates.phone.trim() && updates.phone.trim() !== user.phone) {
      user.phone = updates.phone.trim();
      dirty = true;
    }
    if (!dirty) return user;
    return this.userRepo.save(user);
  }

  async archiveUserChangeIfModified(params: {
    user: User;
    previousRegistration: PatientRegistration | null;
    incoming: {
      name?: string;
      age?: number;
      phone?: string;
      title?: PatientTitle;
      ageMonths?: number;
      gender?: Gender;
      clinicName?: string;
      height?: number;
      weight?: number;
      systolic?: number;
      diastolic?: number;
    };
  }): Promise<UserRecord | null> {
    const { user, previousRegistration, incoming } = params;
    const prevIdentity = previousRegistration?.patientIdentity;
    const prevMeasurements = previousRegistration?.bodyMeasurements;
    const prevBp = previousRegistration?.bloodPressureVitals;

    const changedFields: string[] = [];
    const checkDiff = (field: string, prevVal: unknown, nextVal: unknown) => {
      if (nextVal === undefined) return;
      const normalizedPrev = prevVal ?? undefined;
      const normalizedNext = nextVal ?? undefined;
      if (normalizedPrev !== normalizedNext) {
        changedFields.push(field);
      }
    };

    checkDiff('name', prevIdentity?.name ?? user.name, incoming.name?.trim());
    checkDiff('age', prevIdentity?.age ?? user.age, incoming.age);
    checkDiff('phone', prevIdentity?.phone ?? user.phone, incoming.phone?.trim());
    checkDiff('title', prevIdentity?.title, incoming.title);
    checkDiff('ageMonths', prevIdentity?.ageMonths, incoming.ageMonths);
    checkDiff('gender', prevIdentity?.gender, incoming.gender);
    checkDiff('clinicName', previousRegistration?.clinicName, incoming.clinicName?.trim());
    checkDiff('height', prevMeasurements?.height, incoming.height);
    checkDiff('weight', prevMeasurements?.weight, incoming.weight);
    checkDiff('systolic', prevBp?.systolic, incoming.systolic);
    checkDiff('diastolic', prevBp?.diastolic, incoming.diastolic);

    if (changedFields.length === 0) {
      return null;
    }

    const record = this.userRecordRepo.create({
      _id: new ObjectId(),
      recordId: randomUUID(),
      userId: user._id,
      patientId: user.patientId,
      previousRegistrationId: previousRegistration?._id,
      changedFields,
      oldData: {
        name: user.name,
        age: user.age,
        phone: user.phone,
        patientId: user.patientId,
        clinicName: previousRegistration?.clinicName,
        patientIdentity: prevIdentity
          ? {
              name: prevIdentity.name,
              title: prevIdentity.title,
              age: prevIdentity.age,
              ageMonths: prevIdentity.ageMonths,
              gender: prevIdentity.gender,
              phone: prevIdentity.phone,
            }
          : undefined,
        bodyMeasurements: prevMeasurements
          ? {
              height: prevMeasurements.height,
              weight: prevMeasurements.weight,
            }
          : undefined,
        bloodPressureVitals: prevBp
          ? {
              systolic: prevBp.systolic,
              diastolic: prevBp.diastolic,
            }
          : undefined,
      },
    });

    const savedRecord = await this.userRecordRepo.save(record);
    this.logger.log(
      `Archived old data for user ${user._id.toHexString()} into user_record (recordId: ${savedRecord.recordId}, changed: ${changedFields.join(', ')})`,
    );
    return savedRecord;
  }

  async getUserRecords(identifier: string): Promise<UserRecord[]> {
    const user = await this.findOrFailByIdentifier(identifier);
    return this.userRecordRepo.find({
      where: {
        $or: [{ userId: user._id }, { patientId: user.patientId }],
      } as any,
      order: { createdAt: 'DESC', _id: 'DESC' },
    });
  }
}
