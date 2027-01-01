/**
 * Web database module entry point (sql.js + IndexedDB persistence).
 */
export {
  createDatabaseSnapshotBackup,
  exportDatabaseSnapshot,
  getActiveDatabase,
  getDatabase,
  getLocalBackupKeyPrefix,
  listLocalBackupKeys,
  loadSqlJs,
  readIndexedDbSnapshot,
  replaceDatabaseSnapshot,
} from './database.web';
