import type { MigrationInterface, QueryRunner } from 'typeorm';
import type { MongoQueryRunner } from 'typeorm/driver/mongodb/MongoQueryRunner.js';

export class AllowMultiplePatientsPerPhone1733410000000 implements MigrationInterface {
  name = 'AllowMultiplePatientsPerPhone1733410000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const mongoRunner = queryRunner as MongoQueryRunner;

    try {
      const existingIndexes = await mongoRunner.collectionIndexes('patient');
      let hasNonUniquePhoneIndex = false;

      for (const idx of existingIndexes as Array<{
        name?: string;
        key?: Record<string, unknown>;
        unique?: boolean;
      }>) {
        if (JSON.stringify(idx.key) === JSON.stringify({ phone: 1 })) {
          if (idx.unique && idx.name) {
            await mongoRunner.dropCollectionIndex('patient', idx.name);
          } else if (!idx.unique) {
            hasNonUniquePhoneIndex = true;
          }
        }
      }

      if (!hasNonUniquePhoneIndex) {
        await mongoRunner.createCollectionIndex(
          'patient',
          { phone: 1 },
          { name: 'idx_patient_phone' },
        );
      }
    } catch {
      await mongoRunner.createCollectionIndex(
        'patient',
        { phone: 1 },
        { name: 'idx_patient_phone' },
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const mongoRunner = queryRunner as MongoQueryRunner;
    try {
      const exists = await mongoRunner.collectionIndexExists('patient', 'idx_patient_phone');
      if (exists) {
        await mongoRunner.dropCollectionIndex('patient', 'idx_patient_phone');
      }
    } catch {
      // Ignore if index does not exist.
    }
  }
}
