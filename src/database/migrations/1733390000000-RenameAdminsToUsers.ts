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
    const filter = doc.email ? { email: doc.email } : { _id: doc._id };
    await mongoRunner.updateOne(
      newCollection,
      filter,
      { $setOnInsert: doc },
      { upsert: true },
    );
  }

  const db = mongoRunner.databaseConnection.db(mongoRunner.dataSource.driver.database);
  await db.dropCollection(oldCollection);
}

async function deduplicateByEmail(
  mongoRunner: MongoQueryRunner,
  collectionName: string,
): Promise<void> {
  const docs = await mongoRunner
    .cursor(collectionName, {})
    .sort({ updatedAt: -1, createdAt: -1 })
    .toArray();
  const seenEmails = new Set<string>();

  for (const doc of docs) {
    const email = typeof doc.email === 'string' ? doc.email.trim().toLowerCase() : '';
    if (!email) continue;
    if (seenEmails.has(email)) {
      await mongoRunner.deleteOne(collectionName, { _id: doc._id });
    } else {
      seenEmails.add(email);
    }
  }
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

export class RenameAdminsToUsers1733390000000 implements MigrationInterface {
  name = 'RenameAdminsToUsers1733390000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const mongoRunner = queryRunner as MongoQueryRunner;

    await migrateAndDropCollection(mongoRunner, 'admins', 'users');
    await deduplicateByEmail(mongoRunner, 'users');

    await ensureIndex(mongoRunner, 'users', { email: 1 }, {
      unique: true,
      name: 'idx_users_email_unique',
    });
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const mongoRunner = queryRunner as MongoQueryRunner;

    await migrateAndDropCollection(mongoRunner, 'users', 'admins');
    await deduplicateByEmail(mongoRunner, 'admins');

    await ensureIndex(mongoRunner, 'admins', { email: 1 }, {
      unique: true,
      name: 'idx_admins_email_unique',
    });
  }
}
