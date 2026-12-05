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

    // Patient collection (basic patient identity & unique patientId/phone)
    await ensureIndex(mongoRunner, 'patient', { phone: 1 }, {
      unique: true,
      name: 'idx_patient_phone_unique',
    });
    await ensureIndex(mongoRunner, 'patient', { patientId: 1 }, {
      unique: true,
      name: 'idx_patient_id_unique',
    });

    // Patient Details collection (clinical records linked to patient)
    await ensureIndex(mongoRunner, 'patient_details', { userId: 1, createdAt: -1 }, {
      name: 'idx_patient_details_user_created',
    });
    await ensureIndex(mongoRunner, 'patient_details', { patientId: 1, createdAt: -1 }, {
      name: 'idx_patient_details_patient_created',
    });
    await ensureIndex(mongoRunner, 'patient_details', { 'patientIdentity.phone': 1 }, {
      name: 'idx_patient_details_phone',
    });
    await ensureIndex(mongoRunner, 'patient_details', { 'registrationTimestamp.date': 1 }, {
      name: 'idx_patient_details_date',
    });
    await ensureIndex(mongoRunner, 'patient_details', { createdAt: -1 }, {
      name: 'idx_patient_details_created_desc',
    });
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const mongoRunner = queryRunner as MongoQueryRunner;

    await dropIndexIfExists(mongoRunner, 'patient_details', 'idx_patient_details_created_desc');
    await dropIndexIfExists(mongoRunner, 'patient_details', 'idx_patient_details_date');
    await dropIndexIfExists(mongoRunner, 'patient_details', 'idx_patient_details_phone');
    await dropIndexIfExists(mongoRunner, 'patient_details', 'idx_patient_details_patient_created');
    await dropIndexIfExists(mongoRunner, 'patient_details', 'idx_patient_details_user_created');

    await dropIndexIfExists(mongoRunner, 'patient', 'idx_patient_id_unique');
    await dropIndexIfExists(mongoRunner, 'patient', 'idx_patient_phone_unique');

    await dropIndexIfExists(mongoRunner, 'admins', 'idx_admins_email_unique');
  }
}
