/**
 * Web database module entry point (sql.js + IndexedDB persistence).
 */
export {
  createDatabaseSnapshotBackup,
  exportDatabaseSnapshot,
  getDatabase,
  replaceDatabaseSnapshot,
} from './database.web';
