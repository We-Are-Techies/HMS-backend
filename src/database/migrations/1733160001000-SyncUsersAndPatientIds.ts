import { ObjectId } from 'mongodb';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import type { MongoQueryRunner } from 'typeorm/driver/mongodb/MongoQueryRunner.js';
import { normalizePhone } from '../../patient-registrations/dto/patient-identity.dto.js';

async function collectionExists(
  mongoRunner: MongoQueryRunner,
  collectionName: string,
): Promise<boolean> {
  const db = mongoRunner.databaseConnection.db(mongoRunner.dataSource.driver.database);
  const found = await db.listCollections({ name: collectionName }, { nameOnly: true }).toArray();
  return found.length > 0;
}

async function dropCollectionIfExists(
  mongoRunner: MongoQueryRunner,
  collectionName: string,
): Promise<void> {
  if (await collectionExists(mongoRunner, collectionName)) {
    const db = mongoRunner.databaseConnection.db(mongoRunner.dataSource.driver.database);
    await db.dropCollection(collectionName);
  }
}

export class SyncUsersAndPatientIds1733160001000 implements MigrationInterface {
  name = 'SyncUsersAndPatientIds1733160001000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const mongoRunner = queryRunner as MongoQueryRunner;

    // 1. Ensure default clinicName is populated on existing admin records
    await mongoRunner.updateMany(
      'admins',
      { $or: [{ clinicName: { $exists: false } }, { clinicName: '' }] },
      { $set: { clinicName: 'Varma Nursing Home' } },
    );

    // 2. Initialize sequential VARM patient ID counter if not already present
    await mongoRunner.updateOne(
      'patient_id_counters',
      { _id: 'varm_patient' as any },
      { $setOnInsert: { lastIssued: 0 } },
      { upsert: true },
    );

    // 3. Migrate documents from legacy 'users' -> 'patient' and 'patient_registrations' -> 'patient_details'
    if (await collectionExists(mongoRunner, 'users')) {
      const legacyUsers = await mongoRunner.cursor('users', {}).toArray();
      for (const doc of legacyUsers) {
        await mongoRunner.updateOne(
          'patient',
          { _id: doc._id },
          { $setOnInsert: doc },
          { upsert: true },
        );
      }
    }

    if (await collectionExists(mongoRunner, 'patient_registrations')) {
      const legacyDetails = await mongoRunner.cursor('patient_registrations', {}).toArray();
      for (const doc of legacyDetails) {
        await mongoRunner.updateOne(
          'patient_details',
          { _id: doc._id },
          { $setOnInsert: doc },
          { upsert: true },
        );
      }
    }

    // 4. Remove deprecated 'user_record' collection if it exists
    await dropCollectionIfExists(mongoRunner, 'user_record');

    // 5. Backfill patient_details without userId into patient collection
    const unlinkedRegs = await mongoRunner
      .cursor('patient_details', { userId: { $exists: false } })
      .sort({ createdAt: 1, _id: 1 })
      .toArray();

    for (const reg of unlinkedRegs) {
      const rawPhone = reg?.patientIdentity?.phone;
      if (typeof rawPhone !== 'string' || !rawPhone.trim()) continue;

      const normalizedPhone = normalizePhone(rawPhone);
      if (!/^\d{7,15}$/.test(normalizedPhone)) continue;

      let patient = await mongoRunner
        .cursor('patient', { phone: normalizedPhone })
        .limit(1)
        .next();
      if (!patient) {
        let patientId = reg.patientId;
        if (patientId === undefined || patientId === null) {
          const counter = await mongoRunner.findOneAndUpdate(
            'patient_id_counters',
            { _id: 'varm_patient' as any },
            [{ $set: { lastIssued: { $add: [{ $ifNull: ['$lastIssued', 0] }, 1] } } }],
            { upsert: true, returnDocument: 'after' },
          );
          const seq = Number(counter?.lastIssued ?? 1);
          patientId = `VARM${String(seq).padStart(6, '0')}`;
        }

        const now = new Date();
        const newPatient = {
          _id: new ObjectId(),
          name: String(reg.patientIdentity.name ?? '').trim(),
          age: Number(reg.patientIdentity.age ?? 0),
          phone: normalizedPhone,
          patientId,
          createdAt: reg.createdAt ?? now,
          updatedAt: now,
        };
        await mongoRunner.insertOne('patient', newPatient);
        patient = newPatient;
      }

      await mongoRunner.updateOne(
        'patient_details',
        { _id: reg._id },
        {
          $set: {
            userId: patient._id,
            ...(reg.patientId === undefined ? { patientId: patient.patientId } : {}),
          },
        },
      );
    }
  }

  async down(_queryRunner: QueryRunner): Promise<void> {
    // Non-destructive data migration: keep existing patient & patient_details records intact.
  }
}
