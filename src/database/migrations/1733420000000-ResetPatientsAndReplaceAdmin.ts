import bcrypt from 'bcrypt';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import type { MongoQueryRunner } from 'typeorm/driver/mongodb/MongoQueryRunner.js';

export class ResetPatientsAndReplaceAdmin1733420000000 implements MigrationInterface {
  name = 'ResetPatientsAndReplaceAdmin1733420000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const runner = queryRunner as MongoQueryRunner;
    const database = runner.dataSource.driver.database;
    const password = process.env.HMS_RESET_ADMIN_PASSWORD;
    if (!database || process.env.HMS_CONFIRM_RESET_DATABASE !== database || !password) {
      throw new Error('Confirm the target database and supply the new admin password before running the reset.');
    }

    const db = runner.databaseConnection.db(database);
    const users = db.collection('users');
    const email = 'clinicvarma@gmail.com';
    const now = new Date();
    const passwordHash = await bcrypt.hash(password, 12);

    await users.updateOne(
      { email },
      {
        $set: {
          email,
          password: passwordHash,
          name: 'Clinic Admin',
          role: 'admin',
          clinicName: 'Varma Nursing Home',
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
    await users.deleteMany({ role: 'admin', email: { $ne: email } });
    await db.collection('patient_details').deleteMany({});
    await db.collection('patient').deleteMany({});
    await db.collection('patient_id_counters').deleteMany({});
  }

  async down(): Promise<void> {
    throw new Error('This migration permanently deletes records and cannot be reverted.');
  }
}
