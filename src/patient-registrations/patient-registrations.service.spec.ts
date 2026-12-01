import { ConflictException } from '@nestjs/common';
import { ObjectId } from 'mongodb';
import type { MongoRepository } from 'typeorm';
import { vi } from 'vitest';
import type { PatientRegistration } from './entities/patient-registration.entity.js';
import type { PatientIdCounter } from './entities/patient-id-counter.entity.js';
import type { User } from './entities/user.entity.js';
import { UsersService } from './users.service.js';
import { PatientRegistrationsService } from './patient-registrations.service.js';
import type { RegistrationEventsService } from '../admin/registration-events.service.js';

describe('PatientRegistrationsService & UsersService', () => {
  const phone = '9876543210';
  const numericId = 1_000_000_000_000_000;

  function setupMocks(initialUsers: User[] = [], initialRegistrations: PatientRegistration[] = []) {
    const users = [...initialUsers];
    const registrations = [...initialRegistrations];
    let counterValue = numericId - 1;

    const findOneAndUpdate = vi.fn(async () => {
      counterValue += 1;
      return { lastIssued: counterValue };
    });
    const counterRepo = {
      findOneAndUpdate,
    } as unknown as MongoRepository<PatientIdCounter>;

    const matchesWhere = (doc: Record<string, any>, where: Record<string, any>): boolean => {
      if (!where) return true;
      if (Array.isArray(where.$or)) {
        return where.$or.some((clause) => matchesWhere(doc, clause));
      }
      return Object.entries(where).every(([key, value]) => {
        if (key === 'patientIdentity.phone') {
          return doc.patientIdentity?.phone === value;
        }
        const docVal = doc[key];
        if (value instanceof ObjectId && docVal instanceof ObjectId) {
          return docVal.equals(value);
        }
        return docVal === value;
      });
    };

    const userRepo = {
      findOne: vi.fn(async ({ where }: { where: Record<string, any> }) => {
        return users.find((u) => matchesWhere(u, where)) ?? null;
      }),
      create: vi.fn((data: Partial<User>) => ({ ...data }) as User),
      save: vi.fn(async (user: User) => {
        const idx = users.findIndex((u) => u._id.equals(user._id));
        if (idx >= 0) {
          users[idx] = user;
        } else {
          users.push(user);
        }
        return user;
      }),
    } as unknown as MongoRepository<User>;

    const registrationRepo = {
      find: vi.fn(async ({ where }: { where: Record<string, any> }) => {
        return registrations.filter((r) => matchesWhere(r, where)).reverse();
      }),
      findOne: vi.fn(async ({ where }: { where: Record<string, any> }) => {
        const matched = registrations.filter((r) => matchesWhere(r, where));
        return matched.length ? matched[matched.length - 1] : null;
      }),
      create: vi.fn((data: Partial<PatientRegistration>) => ({ ...data }) as PatientRegistration),
      save: vi.fn(async (reg: PatientRegistration) => {
        registrations.push(reg);
        return reg;
      }),
    } as unknown as MongoRepository<PatientRegistration>;

    const emitRegistration = vi.fn();
    const eventsService = { emitRegistration } as unknown as RegistrationEventsService;

    const usersService = new UsersService(userRepo, counterRepo, registrationRepo);
    const service = new PatientRegistrationsService(registrationRepo, usersService, eventsService);

    return { users, registrations, usersService, service, findOneAndUpdate, emitRegistration };
  }

  it('creates a new User and links PatientRegistration via userId ObjectId and patientId', async () => {
    const { users, registrations, service, emitRegistration } = setupMocks();

    const saved = await service.create({
      clinicName: 'Varma Nursing Home',
      language: 'en',
      patientIdentity: {
        name: 'Rajesh Varma',
        age: 42,
        gender: 'Male',
        phone: '+91 98765 43210',
      },
      bodyMeasurements: { height: 172, weight: 68 },
      bloodPressureVitals: { systolic: 120, diastolic: 80 },
    });

    expect(users).toHaveLength(1);
    expect(users[0].phone).toBe(phone);
    expect(users[0].patientId).toBe(numericId);
    expect(registrations).toHaveLength(1);
    expect(saved.userId?.equals(users[0]._id)).toBe(true);
    expect(saved.patientId).toBe(numericId);
    expect(emitRegistration).toHaveBeenCalledWith(saved, false);
  });

  it('prevents duplicate User creation when the mobile number already exists unless explicitly linked', async () => {
    const existingUserId = new ObjectId();
    const { users, registrations, service } = setupMocks([
      {
        _id: existingUserId,
        name: 'Anita Sharma',
        age: 35,
        phone,
        patientId: numericId,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    await expect(
      service.create({
        patientIdentity: {
          name: 'Anita Sharma',
          age: 35,
          gender: 'Female',
          phone,
        },
      }),
    ).rejects.toThrow(ConflictException);

    expect(users).toHaveLength(1);
    expect(registrations).toHaveLength(0);
  });

  it('links a new clinical registration to an existing User without creating duplicate users', async () => {
    const existingUserId = new ObjectId();
    const { users, registrations, service, findOneAndUpdate } = setupMocks([
      {
        _id: existingUserId,
        name: 'Anita Sharma',
        age: 35,
        phone,
        patientId: numericId,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const followUp = await service.create(
      {
        userId: existingUserId.toHexString(),
        patientIdentity: {
          name: 'Anita Sharma',
          age: 36,
          gender: 'Female',
          phone,
        },
        bodyMeasurements: { height: 162, weight: 58 },
        bloodPressureVitals: { systolic: 118, diastolic: 78 },
      },
      String(numericId),
    );

    expect(users).toHaveLength(1);
    expect(users[0].age).toBe(36);
    expect(registrations).toHaveLength(1);
    expect(followUp.userId?.equals(existingUserId)).toBe(true);
    expect(followUp.patientId).toBe(numericId);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('looks up existing patients by Patient ID or mobile number and includes latest clinical info', async () => {
    const existingUserId = new ObjectId();
    const regId = new ObjectId();
    const { service } = setupMocks(
      [
        {
          _id: existingUserId,
          name: 'Karthik M',
          age: 29,
          phone,
          patientId: numericId,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      [
        {
          _id: regId,
          userId: existingUserId,
          patientId: numericId,
          clinicName: 'Varma Nursing Home',
          patientIdentity: {
            name: 'Karthik M',
            title: 'Mr',
            age: 29,
            gender: 'Male',
            phone,
          },
          bodyMeasurements: { height: 175, weight: 70 },
          bloodPressureVitals: { systolic: 120, diastolic: 80 },
          registrationTimestamp: { date: '2026-12-01', time: '10:00:00' },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    );

    const byPhone = await service.lookup('+91 98765 43210');
    expect(byPhone).toHaveLength(1);
    expect(byPhone[0].userId).toBe(existingUserId.toHexString());
    expect(byPhone[0].patientId).toBe(numericId);
    expect(byPhone[0].bodyMeasurements).toEqual({ height: 175, weight: 70 });

    const byId = await service.lookup(String(numericId));
    expect(byId).toHaveLength(1);
    expect(byId[0].patientIdentity.name).toBe('Karthik M');
  });
});
