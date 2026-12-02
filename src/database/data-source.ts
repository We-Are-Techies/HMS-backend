import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { Admin } from '../admin/entities/admin.entity.js';
import { PatientIdCounter } from '../patient-registrations/entities/patient-id-counter.entity.js';
import { PatientRegistration } from '../patient-registrations/entities/patient-registration.entity.js';
import { UserRecord } from '../patient-registrations/entities/user-record.entity.js';
import { User } from '../patient-registrations/entities/user.entity.js';
import { mongoMigrations } from './migrations/index.js';

try {
  process.loadEnvFile();
} catch {
  // .env is optional when environment variables are already provided
}

export const AppDataSource = new DataSource({
  type: 'mongodb',
  url:
    process.env.MONGODB_URI ??
    'mongodb://127.0.0.1:27017/varma_nursing_home',
  database: process.env.MONGODB_DATABASE ?? 'varma_nursing_home',
  entities: [Admin, PatientRegistration, User, UserRecord, PatientIdCounter],
  migrations: mongoMigrations,
  migrationsTableName: 'migrations',
  synchronize: false,
});
