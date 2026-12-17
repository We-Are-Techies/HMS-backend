import { InitialMongoIndexes1733160000000 } from './1733160000000-InitialMongoIndexes.js';
import { SyncUsersAndPatientIds1733160001000 } from './1733160001000-SyncUsersAndPatientIds.js';
import { RenameCollectionsAndDropUserRecord1733380000000 } from './1733380000000-RenameCollectionsAndDropUserRecord.js';
import { RenameAdminsToUsers1733390000000 } from './1733390000000-RenameAdminsToUsers.js';
import { MigratePatientIdsToYhsFormat1733400000000 } from './1733400000000-MigratePatientIdsToYhsFormat.js';
import { AllowMultiplePatientsPerPhone1733410000000 } from './1733410000000-AllowMultiplePatientsPerPhone.js';
import { ResetPatientsAndReplaceAdmin1733420000000 } from './1733420000000-ResetPatientsAndReplaceAdmin.js';

export const mongoMigrations = [
  InitialMongoIndexes1733160000000,
  SyncUsersAndPatientIds1733160001000,
  RenameCollectionsAndDropUserRecord1733380000000,
  RenameAdminsToUsers1733390000000,
  MigratePatientIdsToYhsFormat1733400000000,
  AllowMultiplePatientsPerPhone1733410000000,
  ResetPatientsAndReplaceAdmin1733420000000,
];
