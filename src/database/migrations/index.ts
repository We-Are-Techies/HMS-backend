import { InitialMongoIndexes1733160000000 } from './1733160000000-InitialMongoIndexes.js';
import { SyncUsersAndPatientIds1733160001000 } from './1733160001000-SyncUsersAndPatientIds.js';
import { RenameCollectionsAndDropUserRecord1733380000000 } from './1733380000000-RenameCollectionsAndDropUserRecord.js';
import { RenameAdminsToUsers1733390000000 } from './1733390000000-RenameAdminsToUsers.js';

export const mongoMigrations = [
  InitialMongoIndexes1733160000000,
  SyncUsersAndPatientIds1733160001000,
  RenameCollectionsAndDropUserRecord1733380000000,
  RenameAdminsToUsers1733390000000,
];
