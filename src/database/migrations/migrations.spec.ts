import { ObjectId } from 'mongodb';
import type { QueryRunner } from 'typeorm';
import { vi } from 'vitest';
import { AppDataSource } from '../data-source.js';
import { InitialMongoIndexes1733160000000 } from './1733160000000-InitialMongoIndexes.js';
import { SyncUsersAndPatientIds1733160001000 } from './1733160001000-SyncUsersAndPatientIds.js';
import { RenameCollectionsAndDropUserRecord1733380000000 } from './1733380000000-RenameCollectionsAndDropUserRecord.js';
import { RenameAdminsToUsers1733390000000 } from './1733390000000-RenameAdminsToUsers.js';
import { MigratePatientIdsToYhsFormat1733400000000 } from './1733400000000-MigratePatientIdsToYhsFormat.js';
import { AllowMultiplePatientsPerPhone1733410000000 } from './1733410000000-AllowMultiplePatientsPerPhone.js';
import { mongoMigrations } from './index.js';

function createMockDb(existingCollections: string[]) {
  const droppedCollections: string[] = [];
  const db = {
    listCollections: vi.fn((filter: { name: string }) => ({
      toArray: async () =>
        existingCollections.includes(filter.name) ? [{ name: filter.name }] : [],
    })),
    dropCollection: vi.fn(async (name: string) => {
      droppedCollections.push(name);
      return true;
    }),
  };
  return {
    droppedCollections,
    databaseConnection: { db: vi.fn(() => db) },
    dataSource: { driver: { database: 'varma_nursing_home' } },
  };
}

describe('MongoDB TypeORM Migrations', () => {
  it('registers migrations with valid 13-digit timestamps in AppDataSource', () => {
    expect(mongoMigrations).toHaveLength(6);
    expect(AppDataSource.options.type).toBe('mongodb');
    expect(AppDataSource.options.migrations).toEqual(mongoMigrations);

    for (const MigrationCls of mongoMigrations) {
      const timestamp = parseInt(MigrationCls.name.slice(-13), 10);
      expect(Number.isNaN(timestamp)).toBe(false);
    }
  });

  it('InitialMongoIndexes creates patient and patient_details indexes and skips already-existing key specs', async () => {
    const created: Array<{ collection: string; indexSpec: Record<string, 1 | -1>; options: unknown }> = [];
    const dropped: Array<{ collection: string; indexName: string }> = [];

    const mockRunner = {
      collectionIndexes: vi.fn(async (collectionName: string) => {
        if (collectionName === 'admins') {
          return [{ key: { email: 1 }, name: 'email_1' }];
        }
        return [];
      }),
      createCollectionIndex: vi.fn(
        async (collection: string, indexSpec: Record<string, 1 | -1>, options: unknown) => {
          created.push({ collection, indexSpec, options });
          return 'ok';
        },
      ),
      collectionIndexExists: vi.fn(async () => true),
      dropCollectionIndex: vi.fn(async (collection: string, indexName: string) => {
        dropped.push({ collection, indexName });
        return {};
      }),
    } as unknown as QueryRunner;

    const migration = new InitialMongoIndexes1733160000000();
    await migration.up(mockRunner);

    expect(created.some((c) => c.collection === 'admins')).toBe(false);
    expect(created.filter((c) => c.collection === 'patient')).toHaveLength(2);
    expect(created.filter((c) => c.collection === 'patient_details')).toHaveLength(5);

    await migration.down(mockRunner);
    expect(dropped).toHaveLength(8);
  });

  it('SyncUsersAndPatientIds initializes counter, drops user_record if present, and links unlinked patient_details', async () => {
    const legacyRegId = new ObjectId();
    const updateMany = vi.fn(async () => ({ modifiedCount: 1 }));
    const updateOne = vi.fn(async () => ({ modifiedCount: 1 }));
    const findOneAndUpdate = vi.fn(async () => ({ lastIssued: 1 }));
    const insertOne = vi.fn(async () => ({ insertedId: new ObjectId() }));
    const { droppedCollections, databaseConnection, dataSource } = createMockDb(['user_record']);
    const cursor = vi.fn((collectionName: string) => {
      if (collectionName === 'patient') {
        return {
          limit: () => ({
            next: async () => null,
          }),
        };
      }
      return {
        sort: () => ({
          toArray: async () => [
            {
              _id: legacyRegId,
              patientIdentity: { name: 'Legacy Patient', age: 40, phone: '+91 98765 43210' },
              createdAt: new Date(),
            },
          ],
        }),
      };
    });

    const mockRunner = {
      databaseConnection,
      dataSource,
      updateMany,
      updateOne,
      findOneAndUpdate,
      insertOne,
      cursor,
    } as unknown as QueryRunner;

    const migration = new SyncUsersAndPatientIds1733160001000();
    await migration.up(mockRunner);

    expect(updateMany).toHaveBeenCalledWith(
      'admins',
      { $or: [{ clinicName: { $exists: false } }, { clinicName: '' }] },
      { $set: { clinicName: 'Varma Nursing Home' } },
    );
    expect(updateOne).toHaveBeenCalledWith(
      'patient_id_counters',
      { _id: 'varm_patient' },
      { $setOnInsert: { lastIssued: 0 } },
      { upsert: true },
    );
    expect(droppedCollections).toEqual(['user_record']);
    expect(insertOne).toHaveBeenCalledTimes(1);
    const [targetCollection, insertedPatient] = (insertOne.mock.calls as unknown[][])[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(targetCollection).toBe('patient');
    expect(insertedPatient.phone).toBe('9876543210');
    expect(insertedPatient.patientId).toBe('VARM000001');
  });

  it('RenameCollectionsAndDropUserRecord migrates users -> patient, patient_registrations -> patient_details, and drops old collections', async () => {
    const userDoc = { _id: new ObjectId(), name: 'Test', age: 30, phone: '9876543210', patientId: 'VARM000001' };
    const detailDoc = { _id: new ObjectId(), userId: userDoc._id, patientId: 'VARM000001' };
    const updateOne = vi.fn(async () => ({ modifiedCount: 1 }));
    const { droppedCollections, databaseConnection, dataSource } = createMockDb([
      'users',
      'patient_registrations',
      'user_record',
    ]);
    const cursor = vi.fn((name: string) => ({
      toArray: async () => (name === 'users' ? [userDoc] : name === 'patient_registrations' ? [detailDoc] : []),
    }));
    const collectionIndexes = vi.fn(async () => []);
    const createCollectionIndex = vi.fn(async () => 'ok');

    const mockRunner = {
      databaseConnection,
      dataSource,
      cursor,
      updateOne,
      collectionIndexes,
      createCollectionIndex,
    } as unknown as QueryRunner;

    const migration = new RenameCollectionsAndDropUserRecord1733380000000();
    await migration.up(mockRunner);

    expect(updateOne).toHaveBeenCalledWith(
      'patient',
      { _id: userDoc._id },
      { $setOnInsert: userDoc },
      { upsert: true },
    );
    expect(updateOne).toHaveBeenCalledWith(
      'patient_details',
      { _id: detailDoc._id },
      { $setOnInsert: detailDoc },
      { upsert: true },
    );
    expect(droppedCollections).toEqual(['users', 'patient_registrations', 'user_record']);
  });

  it('RenameAdminsToUsers migrates admins -> users, ensures unique email index, and drops admins', async () => {
    const adminDoc = {
      _id: new ObjectId(),
      name: 'Varma Admin',
      email: 'admin@varmanursinghome.com',
      password: '$2b$10$hashedvalue',
      role: 'admin',
      clinicName: 'Varma Nursing Home',
    };
    const updateOne = vi.fn(async () => ({ modifiedCount: 1 }));
    const deleteOne = vi.fn(async () => ({ deletedCount: 1 }));
    const { droppedCollections, databaseConnection, dataSource } = createMockDb(['admins']);
    const cursor = vi.fn(() => {
      const result = [adminDoc];
      return {
        toArray: async () => result,
        sort: () => ({
          toArray: async () => result,
        }),
      };
    });
    const collectionIndexes = vi.fn(async () => []);
    const createCollectionIndex = vi.fn(async () => 'ok');

    const mockRunner = {
      databaseConnection,
      dataSource,
      cursor,
      updateOne,
      deleteOne,
      collectionIndexes,
      createCollectionIndex,
    } as unknown as QueryRunner;

    const migration = new RenameAdminsToUsers1733390000000();
    await migration.up(mockRunner);

    expect(updateOne).toHaveBeenCalledWith(
      'users',
      { email: adminDoc.email },
      { $setOnInsert: adminDoc },
      { upsert: true },
    );
    expect(createCollectionIndex).toHaveBeenCalledWith(
      'users',
      { email: 1 },
      { unique: true, name: 'idx_users_email_unique' },
    );
    expect(droppedCollections).toEqual(['admins']);
  });

  it('MigratePatientIdsToYhsFormat converts legacy patient IDs in patient, patient_details, and counters to YHS00001 format', async () => {
    const firstPatientId = new ObjectId();
    const secondPatientId = new ObjectId();
    const patientsList = [
      { _id: firstPatientId, name: 'ABU', age: 22, phone: '7806987923', patientId: '6b0a8db6b1cfa2db88b13162' },
      { _id: secondPatientId, name: 'AUSTIN', age: 13, phone: '8030849399', patientId: 'VARM000001' },
    ];
    const updateOne = vi.fn(async () => ({ modifiedCount: 1 }));
    const updateMany = vi.fn(async () => ({ modifiedCount: 1 }));
    const deleteOne = vi.fn(async () => ({ deletedCount: 1 }));
    const insertOne = vi.fn(async () => ({ insertedId: new ObjectId() }));

    const cursor = vi.fn((collection: string) => {
      if (collection === 'patient') {
        return {
          sort: () => ({
            toArray: async () => patientsList,
          }),
          limit: () => ({ next: async () => null }),
        };
      }
      if (collection === 'patient_details') {
        return {
          sort: () => ({
            toArray: async () => [],
          }),
        };
      }
      return {
        limit: () => ({ next: async () => null }),
      };
    });

    const mockRunner = {
      cursor,
      updateOne,
      updateMany,
      deleteOne,
      insertOne,
    } as unknown as QueryRunner;

    const migration = new MigratePatientIdsToYhsFormat1733400000000();
    await migration.up(mockRunner);

    expect(updateOne).toHaveBeenCalledWith(
      'patient',
      { _id: firstPatientId },
      { $set: { patientId: 'YHS00001' } },
    );
    expect(updateOne).toHaveBeenCalledWith(
      'patient',
      { _id: secondPatientId },
      { $set: { patientId: 'YHS00002' } },
    );
    expect(updateMany).toHaveBeenCalledWith(
      'patient_details',
      { $or: [{ userId: firstPatientId }, { patientId: '6b0a8db6b1cfa2db88b13162' }] },
      { $set: { userId: firstPatientId, patientId: 'YHS00001' } },
    );
    expect(updateMany).toHaveBeenCalledWith(
      'patient_details',
      { $or: [{ userId: secondPatientId }, { patientId: 'VARM000001' }] },
      { $set: { userId: secondPatientId, patientId: 'YHS00002' } },
    );
    expect(updateOne).toHaveBeenCalledWith(
      'patient_id_counters',
      { _id: 'yhs_patient' },
      { $set: { lastIssued: 2 } },
      { upsert: true },
    );
    expect(deleteOne).toHaveBeenCalledWith('patient_id_counters', { _id: 'varm_patient' });
  });

  it('AllowMultiplePatientsPerPhone drops unique phone index and creates non-unique phone index', async () => {
    const collectionIndexes = vi.fn(async () => [
      { name: 'idx_patient_phone_unique', key: { phone: 1 }, unique: true },
      { name: 'idx_patient_id_unique', key: { patientId: 1 }, unique: true },
    ]);
    const dropCollectionIndex = vi.fn(async () => ({}));
    const createCollectionIndex = vi.fn(async () => 'ok');

    const mockRunner = {
      collectionIndexes,
      dropCollectionIndex,
      createCollectionIndex,
    } as unknown as QueryRunner;

    const migration = new AllowMultiplePatientsPerPhone1733410000000();
    await migration.up(mockRunner);

    expect(dropCollectionIndex).toHaveBeenCalledWith('patient', 'idx_patient_phone_unique');
    expect(createCollectionIndex).toHaveBeenCalledWith(
      'patient',
      { phone: 1 },
      { name: 'idx_patient_phone' },
    );
  });
});
