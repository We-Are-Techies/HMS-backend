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
import { PatientRegistration } from './entities/patient-registration.entity.js';
import { User } from './entities/user.entity.js';

const YHS_ID_REGEX = /^YHS\d{5,}$/;

export interface UserSummary {
  _id: string;
  name: string;
  age: number;
  phone: string;
  patientId: string;
}

export interface CheckPhoneMatch {
  user: UserSummary;
  latestRegistration?: PatientRegistration | null;
}

export interface CheckPhoneResult {
  exists: boolean;
  user?: UserSummary;
  latestRegistration?: PatientRegistration | null;
  matches?: CheckPhoneMatch[];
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
        const patientId =
          typeof reg.patientId === 'string' && YHS_ID_REGEX.test(reg.patientId)
            ? reg.patientId
            : await this.allocatePatientId();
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
      if (reg.patientId !== user.patientId) {
        reg.patientId = user.patientId;
      }
      await this.registrationRepo.save(reg);
    }
  }

  async allocatePatientId(): Promise<string> {
    const counter = await this.patientIdCounter.findOneAndUpdate(
      { _id: 'yhs_patient' },
      [{ $set: { lastIssued: { $add: [{ $ifNull: ['$lastIssued', 0] }, 1] } } }],
      { upsert: true, returnDocument: 'after' },
    );
    const seq: unknown = counter?.lastIssued;
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) {
      throw new ServiceUnavailableException('Could not allocate a patient ID');
    }
    return `YHS${String(seq).padStart(5, '0')}`;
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
      order: { createdAt: 'DESC', _id: 'DESC' },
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

  async findAllByPhone(phone: string): Promise<User[]> {
    const trimmed = phone.trim();
    if (!trimmed) return [];
    const normalized = normalizePhone(trimmed);
    if (!/^\d{7,15}$/.test(normalized)) return [];

    const phoneVariants = [normalized, `91${normalized}`, `+91${normalized}`];
    const users = await this.userRepo.find({
      where: { $or: phoneVariants.map((candidate) => ({ phone: candidate })) } as any,
      order: { createdAt: 'ASC', _id: 'ASC' },
    });
    if (users.length > 0) return users;

    const single = await this.findByPhone(phone);
    return single ? [single] : [];
  }

  private async syncUserFromLegacyRegistration(
    reg: PatientRegistration,
    normalizedPhone: string,
  ): Promise<User> {
    const patientId =
      typeof reg.patientId === 'string' && YHS_ID_REGEX.test(reg.patientId)
        ? reg.patientId
        : await this.allocatePatientId();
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
        const isPhoneKey = Boolean(error?.keyPattern?.phone);
        if (isPhoneKey) {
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

    const byPhones = await this.findAllByPhone(trimmed);
    for (const user of byPhones) {
      matches.set(user._id.toHexString(), user);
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
    const users = await this.findAllByPhone(phone);
    if (users.length === 0) {
      return { exists: false };
    }
    const matches = await Promise.all(
      users.map(async (user) => ({
        user: this.toUserSummary(user),
        latestRegistration: await this.getLatestRegistrationForUser(user),
      })),
    );
    const primary = matches[0];
    return {
      exists: true,
      user: primary.user,
      latestRegistration: primary.latestRegistration,
      matches,
    };
  }

  async createUser(input: {
    name: string;
    age: number;
    phone: string;
    patientId?: string;
    allowDuplicatePhone?: boolean;
  }): Promise<User> {
    const normalizedPhone = this.validatePhone(input.phone);
    if (!input.allowDuplicatePhone) {
      const existing = await this.findByPhone(normalizedPhone);
      if (existing) {
        throw new ConflictException({
          message: 'This mobile number is already registered.',
          code: 'MOBILE_ALREADY_REGISTERED',
          existingUser: this.toUserSummary(existing),
        });
      }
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
}
