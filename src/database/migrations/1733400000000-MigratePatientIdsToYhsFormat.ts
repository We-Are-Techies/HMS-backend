import { ObjectId } from 'mongodb';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import type { MongoQueryRunner } from 'typeorm/driver/mongodb/MongoQueryRunner.js';

const YHS_ID_REGEX = /^YHS(\d{5,})$/;

function formatYhsPatientId(seq: number): string {
  return `YHS${String(seq).padStart(5, '0')}`;
}

function normalizePhone(phone: string): string {
  const digits = phone.replace(/[\s()+.-]/g, '');
  return /^91\d{10}$/.test(digits) ? digits.slice(2) : digits;
}

export class MigratePatientIdsToYhsFormat1733400000000 implements MigrationInterface {
  name = 'MigratePatientIdsToYhsFormat1733400000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const mongoRunner = queryRunner as MongoQueryRunner;

    // 1. Load existing patients chronologically so sequential IDs follow registration order
    const patients = await mongoRunner
      .cursor('patient', {})
      .sort({ createdAt: 1, _id: 1 })
      .toArray();

    const usedSeqs = new Set<number>();
    let maxSeq = 0;

    for (const p of patients) {
      if (typeof p.patientId === 'string') {
        const match = YHS_ID_REGEX.exec(p.patientId);
        if (match) {
          const seq = Number(match[1]);
          usedSeqs.add(seq);
          if (seq > maxSeq) maxSeq = seq;
        }
      }
    }

    let nextCursor = 1;
    const allocateNextYhsId = (): string => {
      while (usedSeqs.has(nextCursor)) {
        nextCursor += 1;
      }
      const seq = nextCursor;
      usedSeqs.add(seq);
      if (seq > maxSeq) maxSeq = seq;
      nextCursor += 1;
      return formatYhsPatientId(seq);
    };

    // 2. Migrate any patient record whose patientId is not in YHS00001 format
    for (const patient of patients) {
      const hasValidYhsId =
        typeof patient.patientId === 'string' && YHS_ID_REGEX.test(patient.patientId);

      const targetPatientId = hasValidYhsId ? String(patient.patientId) : allocateNextYhsId();

      if (!hasValidYhsId) {
        await mongoRunner.updateOne(
          'patient',
          { _id: patient._id },
          { $set: { patientId: targetPatientId } },
        );
      }

      const detailFilter: Record<string, unknown>[] = [{ userId: patient._id }];
      if (patient.patientId !== undefined && patient.patientId !== null) {
        detailFilter.push({ patientId: patient.patientId });
      }

      await mongoRunner.updateMany(
        'patient_details',
        { $or: detailFilter },
        { $set: { userId: patient._id, patientId: targetPatientId } },
      );
    }

    // 3. Migrate any remaining patient_details documents whose patientId is still not YHSxxxxx
    const unmigratedDetails = await mongoRunner
      .cursor('patient_details', {
        $or: [
          { patientId: { $exists: false } },
          { patientId: null },
          { patientId: { $not: YHS_ID_REGEX } },
        ],
      })
      .sort({ createdAt: 1, _id: 1 })
      .toArray();

    for (const detail of unmigratedDetails) {
      let linkedPatient: Record<string, any> | null = null;

      if (detail.userId) {
        linkedPatient = await mongoRunner
          .cursor('patient', { _id: detail.userId })
          .limit(1)
          .next();
      }

      const rawPhone = detail?.patientIdentity?.phone;
      const normalizedPhone = typeof rawPhone === 'string' ? normalizePhone(rawPhone) : '';

      if (!linkedPatient && normalizedPhone) {
        linkedPatient = await mongoRunner
          .cursor('patient', { phone: normalizedPhone })
          .limit(1)
          .next();
      }

      if (!linkedPatient && normalizedPhone && /^\d{7,15}$/.test(normalizedPhone)) {
        const newPatientId = allocateNextYhsId();
        const now = new Date();
        const newPatient = {
          _id: new ObjectId(),
          name: String(detail.patientIdentity?.name ?? '').trim(),
          age: Number(detail.patientIdentity?.age ?? 0),
          phone: normalizedPhone,
          patientId: newPatientId,
          createdAt: detail.createdAt ?? now,
          updatedAt: now,
        };
        await mongoRunner.insertOne('patient', newPatient);
        linkedPatient = newPatient;
      }

      if (linkedPatient) {
        await mongoRunner.updateOne(
          'patient_details',
          { _id: detail._id },
          { $set: { userId: linkedPatient._id, patientId: linkedPatient.patientId } },
        );
      } else {
        const fallbackId = allocateNextYhsId();
        await mongoRunner.updateOne(
          'patient_details',
          { _id: detail._id },
          { $set: { patientId: fallbackId } },
        );
      }
    }

    // 4. Sync yhs_patient counter to at least maxSeq and remove legacy varm_patient counter
    const existingYhsCounter = await mongoRunner
      .cursor('patient_id_counters', { _id: 'yhs_patient' as any })
      .limit(1)
      .next();
    const existingLastIssued = Number(existingYhsCounter?.lastIssued ?? 0);
    const finalLastIssued = Math.max(
      Number.isFinite(existingLastIssued) ? existingLastIssued : 0,
      maxSeq,
    );

    await mongoRunner.updateOne(
      'patient_id_counters',
      { _id: 'yhs_patient' as any },
      { $set: { lastIssued: finalLastIssued } },
      { upsert: true },
    );
    await mongoRunner.deleteOne('patient_id_counters', { _id: 'varm_patient' as any });
  }

  async down(_queryRunner: QueryRunner): Promise<void> {
    // Re-keying legacy IDs to YHSxxxxx format is not losslessly reversible.
  }
}
