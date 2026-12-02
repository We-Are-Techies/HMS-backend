import type { MigrationInterface, QueryRunner } from 'typeorm';
import type { MongoQueryRunner } from 'typeorm/driver/mongodb/MongoQueryRunner.js';

async function ensureIndex(
  mongoRunner: MongoQueryRunner,
  collectionName: string,
  indexSpec: Record<string, 1 | -1>,
  options: { unique?: boolean; name: string },
): Promise<void> {
  try {
    const existingIndexes = await mongoRunner.collectionIndexes(collectionName);
    const targetKeyJson = JSON.stringify(indexSpec);
    const alreadyExists = existingIndexes.some(
      (idx: { key?: Record<string, unknown> }) =>
        JSON.stringify(idx.key) === targetKeyJson,
    );
    if (alreadyExists) return;
  } catch {
    // Collection may not exist yet; createCollectionIndex will create it.
  }

  await mongoRunner.createCollectionIndex(collectionName, indexSpec, options);
}

async function dropIndexIfExists(
  mongoRunner: MongoQueryRunner,
  collectionName: string,
  indexName: string,
): Promise<void> {
  try {
    const exists = await mongoRunner.collectionIndexExists(collectionName, indexName);
    if (exists) {
      await mongoRunner.dropCollectionIndex(collectionName, indexName);
    }
  } catch {
    // Ignore if collection or index does not exist.
  }
}

export class InitialMongoIndexes1733160000000 implements MigrationInterface {
  name = 'InitialMongoIndexes1733160000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const mongoRunner = queryRunner as MongoQueryRunner;

    // Admins collection
    await ensureIndex(mongoRunner, 'admins', { email: 1 }, {
      unique: true,
      name: 'idx_admins_email_unique',
    });

    // Users collection (basic user identity & unique patientId/phone)
    await ensureIndex(mongoRunner, 'users', { phone: 1 }, {
      unique: true,
      name: 'idx_users_phone_unique',
    });
    await ensureIndex(mongoRunner, 'users', { patientId: 1 }, {
      unique: true,
      name: 'idx_users_patient_id_unique',
    });

    // User Record collection (historical snapshots on updates)
    await ensureIndex(mongoRunner, 'user_record', { recordId: 1 }, {
      unique: true,
      name: 'idx_user_record_id_unique',
    });
    await ensureIndex(mongoRunner, 'user_record', { userId: 1, createdAt: -1 }, {
      name: 'idx_user_record_user_created',
    });
    await ensureIndex(mongoRunner, 'user_record', { patientId: 1, createdAt: -1 }, {
      name: 'idx_user_record_patient_created',
    });

    // Patient Registrations collection (clinical records linked to users)
    await ensureIndex(mongoRunner, 'patient_registrations', { userId: 1, createdAt: -1 }, {
      name: 'idx_registrations_user_created',
    });
    await ensureIndex(mongoRunner, 'patient_registrations', { patientId: 1, createdAt: -1 }, {
      name: 'idx_registrations_patient_created',
    });
    await ensureIndex(mongoRunner, 'patient_registrations', { 'patientIdentity.phone': 1 }, {
      name: 'idx_registrations_phone',
    });
    await ensureIndex(mongoRunner, 'patient_registrations', { 'registrationTimestamp.date': 1 }, {
      name: 'idx_registrations_date',
    });
    await ensureIndex(mongoRunner, 'patient_registrations', { createdAt: -1 }, {
      name: 'idx_registrations_created_desc',
    });
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const mongoRunner = queryRunner as MongoQueryRunner;

    await dropIndexIfExists(mongoRunner, 'patient_registrations', 'idx_registrations_created_desc');
    await dropIndexIfExists(mongoRunner, 'patient_registrations', 'idx_registrations_date');
    await dropIndexIfExists(mongoRunner, 'patient_registrations', 'idx_registrations_phone');
    await dropIndexIfExists(mongoRunner, 'patient_registrations', 'idx_registrations_patient_created');
    await dropIndexIfExists(mongoRunner, 'patient_registrations', 'idx_registrations_user_created');

    await dropIndexIfExists(mongoRunner, 'user_record', 'idx_user_record_patient_created');
    await dropIndexIfExists(mongoRunner, 'user_record', 'idx_user_record_user_created');
    await dropIndexIfExists(mongoRunner, 'user_record', 'idx_user_record_id_unique');

    await dropIndexIfExists(mongoRunner, 'users', 'idx_users_patient_id_unique');
    await dropIndexIfExists(mongoRunner, 'users', 'idx_users_phone_unique');

    await dropIndexIfExists(mongoRunner, 'admins', 'idx_admins_email_unique');
  }
}
