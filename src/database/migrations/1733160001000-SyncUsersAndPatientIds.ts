import { ObjectId } from 'mongodb';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import type { MongoQueryRunner } from 'typeorm/driver/mongodb/MongoQueryRunner.js';
import { normalizePhone } from '../../patient-registrations/dto/patient-identity.dto.js';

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

    // 3. Backfill legacy patient_registrations without userId into users collection
    const unlinkedRegs = await mongoRunner
      .cursor('patient_registrations', { userId: { $exists: false } })
      .sort({ createdAt: 1, _id: 1 })
      .toArray();

    for (const reg of unlinkedRegs) {
      const rawPhone = reg?.patientIdentity?.phone;
      if (typeof rawPhone !== 'string' || !rawPhone.trim()) continue;

      const normalizedPhone = normalizePhone(rawPhone);
      if (!/^\d{7,15}$/.test(normalizedPhone)) continue;

      let user = await mongoRunner
        .cursor('users', { phone: normalizedPhone })
        .limit(1)
        .next();
      if (!user) {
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
        const newUser = {
          _id: new ObjectId(),
          name: String(reg.patientIdentity.name ?? '').trim(),
          age: Number(reg.patientIdentity.age ?? 0),
          phone: normalizedPhone,
          patientId,
          createdAt: reg.createdAt ?? now,
          updatedAt: now,
        };
        await mongoRunner.insertOne('users', newUser);
        user = newUser;
      }

      await mongoRunner.updateOne(
        'patient_registrations',
        { _id: reg._id },
        {
          $set: {
            userId: user._id,
            ...(reg.patientId === undefined ? { patientId: user.patientId } : {}),
          },
        },
      );
    }
  }

  async down(_queryRunner: QueryRunner): Promise<void> {
    // Non-destructive data migration: keep existing user & patient records intact.
  }
}
