import type { DatabaseSync } from 'node:sqlite';
import { CatalogRecordIndex } from '../../../packages/mcp-server/src/catalog-record-index.js';

export * from '../../../packages/mcp-server/src/catalog-record-index.js';

export function createFencedCatalogRecordIndex(db: DatabaseSync): CatalogRecordIndex {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
    CREATE TABLE IF NOT EXISTS record_index_source_incarnations (
      incarnation INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id TEXT NOT NULL UNIQUE
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS record_index_source_insert AFTER INSERT ON source_registry
    WHEN NEW.authorization_state = 'authorized' BEGIN
      INSERT INTO record_index_source_incarnations (source_id) VALUES (NEW.source_id);
    END;
    CREATE TRIGGER IF NOT EXISTS record_index_source_delete AFTER DELETE ON source_registry BEGIN
      DELETE FROM record_index_source_incarnations WHERE source_id = OLD.source_id;
    END;
    CREATE TRIGGER IF NOT EXISTS record_index_source_update AFTER UPDATE ON source_registry
    WHEN OLD.authorization_state <> NEW.authorization_state OR OLD.canonical_uri <> NEW.canonical_uri
      OR OLD.provider_id <> NEW.provider_id OR OLD.source_kind <> NEW.source_kind
      OR OLD.source_id <> NEW.source_id BEGIN
      DELETE FROM record_index_source_incarnations WHERE source_id = OLD.source_id;
      INSERT INTO record_index_source_incarnations (source_id)
        SELECT NEW.source_id WHERE NEW.authorization_state = 'authorized';
    END;
    INSERT INTO record_index_source_incarnations (source_id)
      SELECT source_id FROM source_registry AS source WHERE authorization_state = 'authorized'
        AND NOT EXISTS (SELECT 1 FROM record_index_source_incarnations WHERE source_id = source.source_id);
    `);
    const index = new CatalogRecordIndex(db, {
      authorizedSourcesSql: `SELECT source_id, incarnation, 'g-' || sources.generation AS generation
        FROM record_index_source_incarnations JOIN source_registry USING (source_id) JOIN sources USING (source_id)
        WHERE source_registry.authorization_state = 'authorized'`,
    });
    db.exec('COMMIT');
    return index;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
