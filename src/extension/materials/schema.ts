import { DatabaseSync } from 'node:sqlite';

export const MATERIAL_APPLICATION_ID = 1247169864;
export const MATERIAL_SCHEMA_VERSION = 1;
export const MATERIAL_SCHEMA = `CREATE TABLE store_meta (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  owner TEXT NOT NULL CHECK (owner = 'jsonlview.material-history'),
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  history_revision INTEGER NOT NULL CHECK (history_revision BETWEEN 0 AND 9223372036854775807),
  verified_copy_total INTEGER NOT NULL CHECK (verified_copy_total BETWEEN 0 AND 9223372036854775807),
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms BETWEEN 0 AND 253402300799999)
) STRICT;
CREATE TABLE materials (
  material_id TEXT NOT NULL PRIMARY KEY CHECK (length(material_id) = 36 AND material_id GLOB '????????-????-????-????-????????????' AND length(replace(material_id, '-', '')) = 32 AND replace(material_id, '-', '') NOT GLOB '*[^0-9a-f]*'),
  revision TEXT NOT NULL CHECK (length(revision) BETWEEN 1 AND 20 AND revision NOT GLOB '*[^0-9]*' AND substr(revision, 1, 1) <> '0' AND (length(revision) < 20 OR revision <= '18446744073709551615')),
  storage TEXT NOT NULL CHECK (storage IN ('source-reference', 'managed-copy')),
  origin TEXT NOT NULL CHECK (origin IN ('studio-drop', 'studio-paste', 'studio-pick')),
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120 AND length(CAST(display_name AS BLOB)) <= 480 AND instr(display_name, char(0)) = 0),
  created_operation_id TEXT NOT NULL CHECK (length(created_operation_id) = 36 AND created_operation_id GLOB '????????-????-????-????-????????????' AND length(replace(created_operation_id, '-', '')) = 32 AND replace(created_operation_id, '-', '') NOT GLOB '*[^0-9a-f]*'),
  lifecycle TEXT NOT NULL CHECK (lifecycle IN ('retained', 'delete-pending')),
  source_uri TEXT CHECK (source_uri IS NULL OR (length(CAST(source_uri AS BLOB)) BETWEEN 1 AND 8192 AND instr(source_uri, char(0)) = 0)),
  source_observation_json TEXT CHECK (source_observation_json IS NULL OR (length(CAST(source_observation_json AS BLOB)) BETWEEN 2 AND 4096 AND json_valid(source_observation_json) AND json_type(source_observation_json) = 'object')),
  blob_id TEXT CHECK (blob_id IS NULL OR (length(blob_id) = 36 AND blob_id GLOB '????????-????-????-????-????????????' AND length(replace(blob_id, '-', '')) = 32 AND replace(blob_id, '-', '') NOT GLOB '*[^0-9a-f]*')),
  blob_bytes INTEGER CHECK (blob_bytes IS NULL OR blob_bytes BETWEEN 0 AND 1048576),
  blob_sha256 TEXT CHECK (blob_sha256 IS NULL OR (length(blob_sha256) = 64 AND blob_sha256 NOT GLOB '*[^0-9a-f]*')),
  blob_dev TEXT CHECK (blob_dev IS NULL OR (length(blob_dev) BETWEEN 1 AND 20 AND blob_dev NOT GLOB '*[^0-9]*' AND substr(blob_dev, 1, 1) <> '0' AND (length(blob_dev) < 20 OR blob_dev <= '18446744073709551615'))),
  blob_ino TEXT CHECK (blob_ino IS NULL OR (length(blob_ino) BETWEEN 1 AND 20 AND blob_ino NOT GLOB '*[^0-9]*' AND substr(blob_ino, 1, 1) <> '0' AND (length(blob_ino) < 20 OR blob_ino <= '18446744073709551615'))),
  verified_copy_count INTEGER NOT NULL CHECK (verified_copy_count BETWEEN 0 AND 10000),
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms BETWEEN 0 AND 253402300799999),
  last_opened_at_ms INTEGER NOT NULL CHECK (last_opened_at_ms BETWEEN 0 AND 253402300799999),
  CHECK ((storage = 'source-reference' AND origin IN ('studio-drop', 'studio-pick') AND source_uri IS NOT NULL AND source_observation_json IS NOT NULL AND blob_id IS NULL AND blob_bytes IS NULL AND blob_sha256 IS NULL AND blob_dev IS NULL AND blob_ino IS NULL) OR (storage = 'managed-copy' AND origin = 'studio-paste' AND source_uri IS NULL AND source_observation_json IS NULL AND blob_id IS NOT NULL AND blob_bytes IS NOT NULL AND blob_sha256 IS NOT NULL AND blob_dev IS NOT NULL AND blob_ino IS NOT NULL))
) STRICT;
CREATE TABLE operations (
  operation_id TEXT NOT NULL PRIMARY KEY CHECK (length(operation_id) = 36 AND operation_id GLOB '????????-????-????-????-????????????' AND length(replace(operation_id, '-', '')) = 32 AND replace(operation_id, '-', '') NOT GLOB '*[^0-9a-f]*'),
  kind TEXT NOT NULL CHECK (kind IN ('retain-reference', 'retain-managed', 'save-copy', 'delete-material', 'retire-operations', 'clear-copy-facts', 'cleanup-stage')),
  state TEXT NOT NULL CHECK (state IN ('accepted', 'staging', 'prepared', 'recovery-required', 'terminal')),
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('succeeded', 'failed', 'cancelled')),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64 AND payload_sha256 NOT GLOB '*[^0-9a-f]*'),
  admitted_view_id TEXT NOT NULL CHECK (length(admitted_view_id) = 36 AND admitted_view_id GLOB '????????-????-????-????-????????????' AND length(replace(admitted_view_id, '-', '')) = 32 AND replace(admitted_view_id, '-', '') NOT GLOB '*[^0-9a-f]*'),
  admitted_connection_epoch TEXT NOT NULL CHECK (length(admitted_connection_epoch) = 36 AND admitted_connection_epoch GLOB '????????-????-????-????-????????????' AND length(replace(admitted_connection_epoch, '-', '')) = 32 AND replace(admitted_connection_epoch, '-', '') NOT GLOB '*[^0-9a-f]*'),
  material_id TEXT CHECK (material_id IS NULL OR (length(material_id) = 36 AND material_id GLOB '????????-????-????-????-????????????' AND length(replace(material_id, '-', '')) = 32 AND replace(material_id, '-', '') NOT GLOB '*[^0-9a-f]*')),
  material_revision TEXT CHECK (material_revision IS NULL OR (length(material_revision) BETWEEN 1 AND 20 AND material_revision NOT GLOB '*[^0-9]*' AND substr(material_revision, 1, 1) <> '0' AND (length(material_revision) < 20 OR material_revision <= '18446744073709551615'))),
  intent_json TEXT NOT NULL CHECK (length(CAST(intent_json AS BLOB)) BETWEEN 2 AND 8192 AND json_valid(intent_json) AND json_type(intent_json) = 'object'),
  result_json TEXT CHECK (result_json IS NULL OR (length(CAST(result_json AS BLOB)) BETWEEN 2 AND 4096 AND json_valid(result_json) AND json_type(result_json) = 'object')),
  reserved_managed_items INTEGER NOT NULL CHECK (reserved_managed_items BETWEEN 0 AND 1),
  reserved_managed_bytes INTEGER NOT NULL CHECK (reserved_managed_bytes BETWEEN 0 AND 1048576),
  reserved_save_bytes INTEGER NOT NULL CHECK (reserved_save_bytes BETWEEN 0 AND 1073741824),
  stage_uri TEXT CHECK (stage_uri IS NULL OR (length(CAST(stage_uri AS BLOB)) BETWEEN 1 AND 8192 AND instr(stage_uri, char(0)) = 0)),
  target_uri TEXT CHECK (target_uri IS NULL OR (length(CAST(target_uri AS BLOB)) BETWEEN 1 AND 8192 AND instr(target_uri, char(0)) = 0)),
  stage_dev TEXT CHECK (stage_dev IS NULL OR (length(stage_dev) BETWEEN 1 AND 20 AND stage_dev NOT GLOB '*[^0-9]*' AND substr(stage_dev, 1, 1) <> '0' AND (length(stage_dev) < 20 OR stage_dev <= '18446744073709551615'))),
  stage_ino TEXT CHECK (stage_ino IS NULL OR (length(stage_ino) BETWEEN 1 AND 20 AND stage_ino NOT GLOB '*[^0-9]*' AND substr(stage_ino, 1, 1) <> '0' AND (length(stage_ino) < 20 OR stage_ino <= '18446744073709551615'))),
  verified_bytes INTEGER CHECK (verified_bytes IS NULL OR verified_bytes BETWEEN 0 AND 1073741824),
  verified_sha256 TEXT CHECK (verified_sha256 IS NULL OR (length(verified_sha256) = 64 AND verified_sha256 NOT GLOB '*[^0-9a-f]*')),
  source_observation_json TEXT CHECK (source_observation_json IS NULL OR (length(CAST(source_observation_json AS BLOB)) BETWEEN 2 AND 4096 AND json_valid(source_observation_json) AND json_type(source_observation_json) = 'object')),
  unresolved_effect INTEGER NOT NULL CHECK (unresolved_effect IN (0, 1)),
  acknowledged INTEGER NOT NULL CHECK (acknowledged IN (0, 1)),
  ack_view_id TEXT CHECK (ack_view_id IS NULL OR (length(ack_view_id) = 36 AND ack_view_id GLOB '????????-????-????-????-????????????' AND length(replace(ack_view_id, '-', '')) = 32 AND replace(ack_view_id, '-', '') NOT GLOB '*[^0-9a-f]*')),
  ack_connection_epoch TEXT CHECK (ack_connection_epoch IS NULL OR (length(ack_connection_epoch) = 36 AND ack_connection_epoch GLOB '????????-????-????-????-????????????' AND length(replace(ack_connection_epoch, '-', '')) = 32 AND replace(ack_connection_epoch, '-', '') NOT GLOB '*[^0-9a-f]*')),
  ack_at_ms INTEGER CHECK (ack_at_ms IS NULL OR ack_at_ms BETWEEN 0 AND 253402300799999),
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms BETWEEN 0 AND 253402300799999),
  updated_at_ms INTEGER NOT NULL CHECK (updated_at_ms BETWEEN 0 AND 253402300799999),
  CHECK ((material_id IS NULL) = (material_revision IS NULL)),
  CHECK ((kind IN ('retain-reference', 'retain-managed', 'save-copy', 'delete-material') AND material_id IS NOT NULL) OR (kind IN ('retire-operations', 'clear-copy-facts', 'cleanup-stage') AND material_id IS NULL)),
  CHECK ((kind = 'retain-managed' AND stage_uri IS NOT NULL AND target_uri IS NULL) OR (kind = 'save-copy' AND stage_uri IS NOT NULL AND target_uri IS NOT NULL) OR (kind IN ('retain-reference', 'delete-material', 'retire-operations', 'clear-copy-facts', 'cleanup-stage') AND stage_uri IS NULL AND target_uri IS NULL)),
  CHECK ((stage_dev IS NULL) = (stage_ino IS NULL)),
  CHECK (stage_dev IS NULL OR stage_uri IS NOT NULL),
  CHECK ((verified_bytes IS NULL) = (verified_sha256 IS NULL)),
  CHECK (kind = 'retain-managed' OR reserved_managed_items = 0),
  CHECK (kind = 'retain-managed' OR reserved_managed_bytes = 0),
  CHECK (kind = 'save-copy' OR reserved_save_bytes = 0),
  CHECK ((state = 'terminal' AND outcome IS NOT NULL) OR state = 'recovery-required' OR (state IN ('accepted', 'staging', 'prepared') AND outcome IS NULL)),
  CHECK (state <> 'terminal' OR (unresolved_effect = 0 AND reserved_managed_items = 0 AND reserved_managed_bytes = 0 AND reserved_save_bytes = 0 AND result_json IS NOT NULL)),
  CHECK (state <> 'prepared' OR (kind = 'save-copy' AND stage_dev IS NOT NULL AND verified_bytes IS NOT NULL AND source_observation_json IS NOT NULL)),
  CHECK ((acknowledged = 0 AND ack_view_id IS NULL AND ack_connection_epoch IS NULL AND ack_at_ms IS NULL) OR (acknowledged = 1 AND state = 'terminal' AND ack_view_id IS NOT NULL AND ack_connection_epoch IS NOT NULL AND ack_at_ms IS NOT NULL))
) STRICT;
CREATE TABLE saved_copies (
  operation_id TEXT NOT NULL PRIMARY KEY CHECK (length(operation_id) = 36 AND operation_id GLOB '????????-????-????-????-????????????' AND length(replace(operation_id, '-', '')) = 32 AND replace(operation_id, '-', '') NOT GLOB '*[^0-9a-f]*'),
  material_id TEXT NOT NULL CHECK (length(material_id) = 36 AND material_id GLOB '????????-????-????-????-????????????' AND length(replace(material_id, '-', '')) = 32 AND replace(material_id, '-', '') NOT GLOB '*[^0-9a-f]*'),
  material_revision TEXT NOT NULL CHECK (length(material_revision) BETWEEN 1 AND 20 AND material_revision NOT GLOB '*[^0-9]*' AND substr(material_revision, 1, 1) <> '0' AND (length(material_revision) < 20 OR material_revision <= '18446744073709551615')),
  destination_uri TEXT NOT NULL CHECK (length(CAST(destination_uri AS BLOB)) BETWEEN 1 AND 8192 AND instr(destination_uri, char(0)) = 0),
  byte_count INTEGER NOT NULL CHECK (byte_count BETWEEN 0 AND 1073741824),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  destination_dev TEXT NOT NULL CHECK (length(destination_dev) BETWEEN 1 AND 20 AND destination_dev NOT GLOB '*[^0-9]*' AND substr(destination_dev, 1, 1) <> '0' AND (length(destination_dev) < 20 OR destination_dev <= '18446744073709551615')),
  destination_ino TEXT NOT NULL CHECK (length(destination_ino) BETWEEN 1 AND 20 AND destination_ino NOT GLOB '*[^0-9]*' AND substr(destination_ino, 1, 1) <> '0' AND (length(destination_ino) < 20 OR destination_ino <= '18446744073709551615')),
  verified_at_ms INTEGER NOT NULL CHECK (verified_at_ms BETWEEN 0 AND 253402300799999)
) STRICT;
CREATE INDEX materials_history ON materials(last_opened_at_ms DESC, material_id);
CREATE INDEX operations_recovery ON operations(state, updated_at_ms, operation_id);
CREATE INDEX saved_copies_material ON saved_copies(material_id, verified_at_ms DESC, operation_id);`;

/** Exact private schema allowlist; never adopt foreign/partial/future files. */
export function verifyMaterialSchema(db: DatabaseSync): boolean {
  const objects = schemaObjects(db);
  const id = db.prepare('PRAGMA application_id').get()?.application_id;
  const version = db.prepare('PRAGMA user_version').get()?.user_version;
  if (id === 0 && version === 0 && objects.length === 0) return false;
  if (id !== MATERIAL_APPLICATION_ID || version !== MATERIAL_SCHEMA_VERSION) throw new Error('Material schema owner mismatch');
  const reference = new DatabaseSync(':memory:', { timeout: 0, enableForeignKeyConstraints: true });
  try {
    reference.exec(MATERIAL_SCHEMA);
    if (JSON.stringify(objects) !== JSON.stringify(schemaObjects(reference))) throw new Error('Material schema mismatch');
  } finally { reference.close(); }
  const statement = db.prepare('SELECT * FROM store_meta');
  statement.setReadBigInts(true);
  const meta = statement.all();
  if (meta.length !== 1 || meta[0]?.singleton !== 1n || meta[0]?.owner !== 'jsonlview.material-history'
    || meta[0]?.schema_version !== 1n) throw new Error('Material metadata mismatch');
  if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok'
    || db.prepare('PRAGMA foreign_key_check').all().length !== 0) throw new Error('Material integrity failure');
  return true;
}
function schemaObjects(db: DatabaseSync): unknown[] {
  return db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name").all()
    .map((row) => ({ ...row, sql: typeof row.sql === 'string' ? row.sql.trim().replace(/\s+/gu, ' ') : row.sql }));
}
