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
  const firstPatientId = 'YHS00001';

  function setupMocks(initialUsers: User[] = [], initialRegistrations: PatientRegistration[] = []) {
    const users = [...initialUsers];
    const registrations = [...initialRegistrations];
    let counterValue = initialUsers.length;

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
      find: vi.fn(async ({ where }: { where: Record<string, any> }) => {
        return users.filter((u) => matchesWhere(u, where));
      }),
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

  it('creates sequential YHS00001, YHS00002 patient IDs and links patient_details via userId ObjectId', async () => {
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
    expect(users[0].patientId).toBe('YHS00001');
    expect(users[1].patientId).toBe('YHS00002');
    expect(registrations).toHaveLength(2);
    expect(savedFirst.userId?.equals(users[0]._id)).toBe(true);
    expect(savedFirst.patientId).toBe('YHS00001');
    expect(savedSecond.patientId).toBe('YHS00002');
    expect(emitRegistration).toHaveBeenCalledWith(savedFirst, false);
  });

  it('prevents duplicate patient creation when the mobile number already exists unless explicitly linked', async () => {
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

  it('creates a new patient with a sequential YHS ID on the same mobile number when allowDuplicatePhone is true', async () => {
    const existingUserId = new ObjectId();
    const { users, registrations, usersService, service } = setupMocks([
      {
        _id: existingUserId,
        name: 'ABU',
        age: 22,
        phone,
        patientId: firstPatientId,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const secondPatient = await service.create({
      allowDuplicatePhone: true,
      patientIdentity: {
        name: 'FATIMA',
        age: 20,
        gender: 'Female',
        phone,
      },
    });

    expect(users).toHaveLength(2);
    expect(registrations).toHaveLength(1);
    expect(secondPatient.patientId).toBe('YHS00002');
    const phoneResult = await usersService.checkPhone(phone);
    expect(phoneResult.exists).toBe(true);
    expect(phoneResult.matches).toHaveLength(2);

    const lookupMatches = await service.lookup(phone);
    expect(lookupMatches).toHaveLength(2);
    expect(lookupMatches.map((m) => m.patientId)).toEqual(['YHS00001', 'YHS00002']);
  });

  it('links a new clinical registration to an existing patient without creating duplicate records', async () => {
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

    const byId = await service.lookup('yhs00001');
    expect(byId).toHaveLength(1);
    expect(byId[0].patientIdentity.name).toBe('Karthik M');
  });

  it('inserts a new patient_details record without overwriting existing records on update', async () => {
    const existingUserId = new ObjectId();
    const originalRegId = new ObjectId();
    const { registrations, service } = setupMocks(
      [
        {
          _id: existingUserId,
          name: 'Meena R',
          age: 40,
          phone,
          patientId: firstPatientId,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      [
        {
          _id: originalRegId,
          userId: existingUserId,
          patientId: firstPatientId,
          clinicName: 'Varma Nursing Home',
          patientIdentity: {
            name: 'Meena R',
            age: 40,
            gender: 'Female',
            phone,
          },
          bodyMeasurements: { height: 158, weight: 60 },
          bloodPressureVitals: { systolic: 118, diastolic: 76 },
          registrationTimestamp: { date: '2026-12-01', time: '09:00:00' },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    );

    const newlyInserted = await service.update(originalRegId.toHexString(), {
      bodyMeasurements: { weight: 63 },
      bloodPressureVitals: { systolic: 124 },
    });

    expect(registrations).toHaveLength(2);
    expect(newlyInserted._id.equals(originalRegId)).toBe(false);
    expect(registrations[0].bodyMeasurements.weight).toBe(60);
    expect(registrations[0].bloodPressureVitals.systolic).toBe(118);
    expect(newlyInserted.bodyMeasurements.weight).toBe(63);
    expect(newlyInserted.bodyMeasurements.height).toBe(158);
    expect(newlyInserted.bloodPressureVitals.systolic).toBe(124);
    expect(newlyInserted.bloodPressureVitals.diastolic).toBe(76);
  });
});
