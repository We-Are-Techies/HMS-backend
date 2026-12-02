import { ConflictException } from '@nestjs/common';
import { ObjectId } from 'mongodb';
import type { MongoRepository } from 'typeorm';
import { vi } from 'vitest';
import type { PatientRegistration } from './entities/patient-registration.entity.js';
import type { PatientIdCounter } from './entities/patient-id-counter.entity.js';
import type { User } from './entities/user.entity.js';
import type { UserRecord } from './entities/user-record.entity.js';
import { UsersService } from './users.service.js';
import { PatientRegistrationsService } from './patient-registrations.service.js';
import type { RegistrationEventsService } from '../admin/registration-events.service.js';

describe('PatientRegistrationsService & UsersService', () => {
  const phone = '9876543210';
  const firstPatientId = 'VARM000001';

  function setupMocks(initialUsers: User[] = [], initialRegistrations: PatientRegistration[] = []) {
    const users = [...initialUsers];
    const registrations = [...initialRegistrations];
    const userRecords: UserRecord[] = [];
    let counterValue = 0;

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

    const userRecordRepo = {
      find: vi.fn(async ({ where }: { where: Record<string, any> }) => {
        return userRecords.filter((rec) => matchesWhere(rec, where)).reverse();
      }),
      create: vi.fn((data: Partial<UserRecord>) => ({ ...data }) as UserRecord),
      save: vi.fn(async (rec: UserRecord) => {
        userRecords.push(rec);
        return rec;
      }),
    } as unknown as MongoRepository<UserRecord>;

    const emitRegistration = vi.fn();
    const eventsService = { emitRegistration } as unknown as RegistrationEventsService;

    const usersService = new UsersService(userRepo, counterRepo, registrationRepo, userRecordRepo);
    const service = new PatientRegistrationsService(registrationRepo, usersService, eventsService);

    return { users, registrations, userRecords, usersService, service, findOneAndUpdate, emitRegistration };
  }

  it('creates sequential VARM000001, VARM000002 User IDs and links PatientRegistration via userId ObjectId', async () => {
    const { users, registrations, service, emitRegistration } = setupMocks();

    const savedFirst = await service.create({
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

    const savedSecond = await service.create({
      clinicName: 'Varma Nursing Home',
      language: 'en',
      patientIdentity: {
        name: 'Priya S',
        age: 28,
        gender: 'Female',
        phone: '9876543211',
      },
    });

    expect(users).toHaveLength(2);
    expect(users[0].phone).toBe(phone);
    expect(users[0].patientId).toBe('VARM000001');
    expect(users[1].patientId).toBe('VARM000002');
    expect(registrations).toHaveLength(2);
    expect(savedFirst.userId?.equals(users[0]._id)).toBe(true);
    expect(savedFirst.patientId).toBe('VARM000001');
    expect(savedSecond.patientId).toBe('VARM000002');
    expect(emitRegistration).toHaveBeenCalledWith(savedFirst, false);
  });

  it('prevents duplicate User creation when the mobile number already exists unless explicitly linked', async () => {
    const existingUserId = new ObjectId();
    const { users, registrations, service } = setupMocks([
      {
        _id: existingUserId,
        name: 'Anita Sharma',
        age: 35,
        phone,
        patientId: firstPatientId,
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
        patientId: firstPatientId,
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
      firstPatientId,
    );

    expect(users).toHaveLength(1);
    expect(users[0].age).toBe(36);
    expect(registrations).toHaveLength(1);
    expect(followUp.userId?.equals(existingUserId)).toBe(true);
    expect(followUp.patientId).toBe(firstPatientId);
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
          patientId: firstPatientId,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      [
        {
          _id: regId,
          userId: existingUserId,
          patientId: firstPatientId,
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
    expect(byPhone[0].patientId).toBe(firstPatientId);
    expect(byPhone[0].bodyMeasurements).toEqual({ height: 175, weight: 70 });

    const byId = await service.lookup('varm000001');
    expect(byId).toHaveLength(1);
    expect(byId[0].patientIdentity.name).toBe('Karthik M');
  });

  it('archives old user data into user_record with unique recordId across multiple updates for the same userId', async () => {
    const existingUserId = new ObjectId();
    const firstRegId = new ObjectId();
    const { userRecords, usersService, service } = setupMocks(
      [
        {
          _id: existingUserId,
          name: 'Deepa K',
          age: 30,
          phone,
          patientId: firstPatientId,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      [
        {
          _id: firstRegId,
          userId: existingUserId,
          patientId: firstPatientId,
          clinicName: 'Varma Nursing Home',
          patientIdentity: {
            name: 'Deepa K',
            title: 'Ms',
            age: 30,
            gender: 'Female',
            phone,
          },
          bodyMeasurements: { height: 160, weight: 55 },
          bloodPressureVitals: { systolic: 115, diastolic: 75 },
          registrationTimestamp: { date: '2026-12-01', time: '09:00:00' },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    );

    // Update 1: age and weight changed
    await service.create(
      {
        userId: existingUserId.toHexString(),
        clinicName: 'Varma Nursing Home',
        patientIdentity: {
          name: 'Deepa K',
          title: 'Ms',
          age: 31,
          gender: 'Female',
          phone,
        },
        bodyMeasurements: { height: 160, weight: 58 },
        bloodPressureVitals: { systolic: 115, diastolic: 75 },
      },
      firstPatientId,
    );

    // Update 2: name and systolic changed
    await service.create(
      {
        userId: existingUserId.toHexString(),
        clinicName: 'Varma Nursing Home',
        patientIdentity: {
          name: 'Deepa Krishnan',
          title: 'Mrs',
          age: 31,
          gender: 'Female',
          phone,
        },
        bodyMeasurements: { height: 160, weight: 58 },
        bloodPressureVitals: { systolic: 122, diastolic: 75 },
      },
      firstPatientId,
    );

    // No-op visit: identical values -> should NOT add an empty-change user_record
    await service.create(
      {
        userId: existingUserId.toHexString(),
        clinicName: 'Varma Nursing Home',
        patientIdentity: {
          name: 'Deepa Krishnan',
          title: 'Mrs',
          age: 31,
          gender: 'Female',
          phone,
        },
        bodyMeasurements: { height: 160, weight: 58 },
        bloodPressureVitals: { systolic: 122, diastolic: 75 },
      },
      firstPatientId,
    );

    expect(userRecords).toHaveLength(2);
    expect(userRecords[0].userId.equals(existingUserId)).toBe(true);
    expect(userRecords[1].userId.equals(existingUserId)).toBe(true);
    expect(userRecords[0].recordId).not.toBe(userRecords[1].recordId);

    // First archived record holds original old data
    expect(userRecords[0].changedFields).toEqual(['age', 'weight']);
    expect(userRecords[0].oldData.age).toBe(30);
    expect(userRecords[0].oldData.bodyMeasurements?.weight).toBe(55);

    // Second archived record holds state before second change
    expect(userRecords[1].changedFields).toEqual(['name', 'title', 'systolic']);
    expect(userRecords[1].oldData.name).toBe('Deepa K');
    expect(userRecords[1].oldData.age).toBe(31);
    expect(userRecords[1].oldData.bloodPressureVitals?.systolic).toBe(115);

    const fetched = await usersService.getUserRecords(existingUserId.toHexString());
    expect(fetched).toHaveLength(2);
  });
});
