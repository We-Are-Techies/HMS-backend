import { ObjectId } from 'mongodb';
import type { QueryRunner } from 'typeorm';
import { vi } from 'vitest';
import { AppDataSource } from '../data-source.js';
import { InitialMongoIndexes1733160000000 } from './1733160000000-InitialMongoIndexes.js';
import { SyncUsersAndPatientIds1733160001000 } from './1733160001000-SyncUsersAndPatientIds.js';
import { mongoMigrations } from './index.js';

describe('MongoDB TypeORM Migrations', () => {
  it('registers migrations with valid 13-digit timestamps in AppDataSource', () => {
    expect(mongoMigrations).toHaveLength(2);
    expect(AppDataSource.options.type).toBe('mongodb');
    expect(AppDataSource.options.migrations).toEqual(mongoMigrations);

    for (const MigrationCls of mongoMigrations) {
      const timestamp = parseInt(MigrationCls.name.slice(-13), 10);
      expect(Number.isNaN(timestamp)).toBe(false);
    }
  });

  it('InitialMongoIndexes creates all required indexes and skips already-existing key specs', async () => {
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

    // admins.email already existed -> skipped; 10 remaining indexes created
    expect(created.some((c) => c.collection === 'admins')).toBe(false);
    expect(created.filter((c) => c.collection === 'users')).toHaveLength(2);
    expect(created.filter((c) => c.collection === 'user_record')).toHaveLength(3);
    expect(created.filter((c) => c.collection === 'patient_registrations')).toHaveLength(5);

    await migration.down(mockRunner);
    expect(dropped).toHaveLength(11);
  });

  it('SyncUsersAndPatientIds initializes counter, defaults clinicName, and links legacy registrations', async () => {
    const legacyRegId = new ObjectId();
    const updateMany = vi.fn(async () => ({ modifiedCount: 1 }));
    const updateOne = vi.fn(async () => ({ modifiedCount: 1 }));
    const findOneAndUpdate = vi.fn(async () => ({ lastIssued: 1 }));
    const insertOne = vi.fn(async () => ({ insertedId: new ObjectId() }));
    const cursor = vi.fn((collectionName: string) => {
      if (collectionName === 'users') {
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
    expect(insertOne).toHaveBeenCalledTimes(1);
    const insertedUser = (insertOne.mock.calls as unknown[][])[0][1] as Record<string, unknown>;
    expect(insertedUser.phone).toBe('9876543210');
    expect(insertedUser.patientId).toBe('VARM000001');
  });
});
