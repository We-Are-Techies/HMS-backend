import {
  Entity,
  ObjectIdColumn,
  Column,
  CreateDateColumn,
} from 'typeorm';
import { ObjectId } from 'mongodb';
import type {
  BloodPressureVitals,
  BodyMeasurements,
  PatientIdentity,
} from './patient-registration.entity.js';

export class UserOldDataSnapshot {
  @Column()
  name: string;

  @Column()
  age: number;

  @Column()
  phone: string;

  @Column()
  patientId: number | string;

  @Column()
  clinicName?: string;

  @Column()
  patientIdentity?: PatientIdentity;

  @Column()
  bodyMeasurements?: BodyMeasurements;

  @Column()
  bloodPressureVitals?: BloodPressureVitals;
}

@Entity('user_record')
export class UserRecord {
  @ObjectIdColumn()
  _id: ObjectId;

  @Column({ unique: true })
  recordId: string;

  @Column()
  userId: ObjectId;

  @Column()
  patientId: number | string;

  @Column()
  previousRegistrationId?: ObjectId;

  @Column()
  changedFields: string[];

  @Column()
  oldData: UserOldDataSnapshot;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt: Date;
}
