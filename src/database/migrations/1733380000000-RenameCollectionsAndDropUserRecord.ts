import type { MigrationInterface, QueryRunner } from 'typeorm';
import type { MongoQueryRunner } from 'typeorm/driver/mongodb/MongoQueryRunner.js';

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

async function migrateAndDropCollection(
  mongoRunner: MongoQueryRunner,
  oldCollection: string,
  newCollection: string,
): Promise<void> {
  if (!(await collectionExists(mongoRunner, oldCollection))) {
    return;
  }

  const docs = await mongoRunner.cursor(oldCollection, {}).toArray();
  for (const doc of docs) {
    await mongoRunner.updateOne(
      newCollection,
      { _id: doc._id },
      { $setOnInsert: doc },
      { upsert: true },
    );
  }

  await dropCollectionIfExists(mongoRunner, oldCollection);
}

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

export class RenameCollectionsAndDropUserRecord1733380000000 implements MigrationInterface {
  name = 'RenameCollectionsAndDropUserRecord1733380000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const mongoRunner = queryRunner as MongoQueryRunner;

    // 1. Move documents from legacy 'users' -> 'patient' and drop 'users'
    await migrateAndDropCollection(mongoRunner, 'users', 'patient');

    // 2. Move documents from legacy 'patient_registrations' -> 'patient_details' and drop 'patient_registrations'
    await migrateAndDropCollection(mongoRunner, 'patient_registrations', 'patient_details');

    // 3. Drop deprecated 'user_record' collection
    await dropCollectionIfExists(mongoRunner, 'user_record');

    // 4. Ensure target indexes exist on 'patient' and 'patient_details'
    await ensureIndex(mongoRunner, 'patient', { phone: 1 }, {
      unique: true,
      name: 'idx_patient_phone_unique',
    });
    await ensureIndex(mongoRunner, 'patient', { patientId: 1 }, {
      unique: true,
      name: 'idx_patient_id_unique',
    });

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

    await migrateAndDropCollection(mongoRunner, 'patient', 'users');
    await migrateAndDropCollection(mongoRunner, 'patient_details', 'patient_registrations');
  }
}
