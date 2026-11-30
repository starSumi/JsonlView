export const sessionListRequestSchema = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "urn:jsonlview:session-list-request:v1",
  "title": "JsonlView session list request v1",
  "type": "object",
  "additionalProperties": false,
  "required": ["schema", "requestId", "sourceId"],
  "properties": {
    "schema": { "const": "jsonlview.session-list.request.v1" },
    "requestId": { "$ref": "#/$defs/opaqueRequestId" },
    "sourceId": { "$ref": "#/$defs/opaqueSourceId" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 20 },
    "cursor": { "type": "string", "pattern": "^[A-Za-z0-9_-]{43}$" },
    "updatedSinceMs": { "type": "integer", "minimum": 0, "maximum": 9007199254740991 },
    "archiveScope": { "enum": ["active", "archived", "all"], "default": "active" },
    "includeTitle": { "type": "boolean", "default": false },
    "searchTerm": { "type": "string", "minLength": 1, "maxLength": 128 }
  },
  "$defs": {
    "opaqueRequestId": {
      "type": "string",
      "minLength": 1,
      "maxLength": 128,
      "pattern": "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"
    },
    "opaqueSourceId": {
      "type": "string",
      "minLength": 1,
      "maxLength": 128,
      "pattern": "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"
    }
  }
} as const;
export const sessionListResultSchema = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "urn:jsonlview:session-list-result:v1",
  "title": "JsonlView session list result v1",
  "oneOf": [
    { "$ref": "#/$defs/success" },
    { "$ref": "#/$defs/failure" }
  ],
  "$defs": {
    "sourceSnapshot": {
      "type": "object",
      "additionalProperties": false,
      "required": ["providerId", "sourceId", "generation", "snapshotId", "storageKind", "byteSpace", "observedSizeBytes", "observedAtMs", "consistency"],
      "properties": {
        "providerId": { "const": "codex" },
        "sourceId": { "type": "string", "minLength": 1, "maxLength": 128, "pattern": "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$" },
        "generation": { "type": "string", "minLength": 1, "maxLength": 128 },
        "snapshotId": { "type": "string", "minLength": 1, "maxLength": 128 },
        "storageKind": { "enum": ["jsonl", "jsonl.zst", "metadata-only", "unknown"] },
        "byteSpace": { "enum": ["physical", "decoded", "none"] },
        "observedSizeBytes": { "type": "string", "pattern": "^(0|[1-9][0-9]*)$", "maxLength": 20 },
        "observedAtMs": { "type": "integer", "minimum": 0, "maximum": 9007199254740991 },
        "consistency": { "const": "observed-metadata" }
      }
    },
    "sessionEntry": {
      "type": "object",
      "additionalProperties": false,
      "required": ["nativeId", "providerTitle", "updatedAtMs", "archiveState", "availability"],
      "properties": {
        "nativeId": { "type": "string", "minLength": 1, "maxLength": 256, "pattern": "^[^\\u0000-\\u001F\\u007F/\\\\]{1,256}$" },
        "providerTitle": { "type": ["string", "null"], "maxLength": 240 },
        "updatedAtMs": { "type": ["integer", "null"], "minimum": 0, "maximum": 9007199254740991 },
        "archiveState": { "enum": ["active", "archived", "unknown"] },
        "availability": { "enum": ["readable", "archived", "metadata-only", "unavailable", "unknown"] }
      }
    },
    "coverage": {
      "type": "object",
      "additionalProperties": false,
      "required": ["examinedEntries", "returnedEntries", "truncatedBy"],
      "properties": {
        "examinedEntries": { "type": "integer", "minimum": 0, "maximum": 1000000 },
        "returnedEntries": { "type": "integer", "minimum": 0, "maximum": 100 },
        "truncatedBy": { "enum": ["none", "page-limit", "scan-budget", "output-budget"] }
      }
    },
    "success": {
      "type": "object",
      "additionalProperties": false,
      "required": ["schema", "requestId", "status", "data", "error"],
      "properties": {
        "schema": { "const": "jsonlview.session-list.result.v1" },
        "requestId": { "type": "string", "minLength": 1, "maxLength": 128 },
        "status": { "enum": ["complete", "partial"] },
        "data": {
          "type": "object",
          "additionalProperties": false,
          "required": ["snapshot", "items", "nextCursor", "coverage"],
          "properties": {
            "snapshot": { "$ref": "#/$defs/sourceSnapshot" },
            "items": { "type": "array", "maxItems": 100, "items": { "$ref": "#/$defs/sessionEntry" } },
            "nextCursor": { "type": ["string", "null"], "pattern": "^[A-Za-z0-9_-]{43}$" },
            "coverage": { "$ref": "#/$defs/coverage" }
          }
        },
        "error": { "type": "null" }
      }
    },
    "failure": {
      "type": "object",
      "additionalProperties": false,
      "required": ["schema", "requestId", "status", "data", "error"],
      "properties": {
        "schema": { "const": "jsonlview.session-list.result.v1" },
        "requestId": { "type": "string", "minLength": 1, "maxLength": 128 },
        "status": { "const": "error" },
        "data": { "type": "null" },
        "error": { "$ref": "#/$defs/domainError" }
      }
    },
    "domainError": {
      "type": "object",
      "additionalProperties": false,
      "required": ["code", "retryable", "message"],
      "properties": {
        "code": { "enum": ["INVALID_ARGUMENT", "SOURCE_NOT_AUTHORIZED", "UNSUPPORTED_PROVIDER", "SOURCE_UNAVAILABLE", "SOURCE_CHANGED", "STALE_CURSOR", "BUDGET_EXCEEDED", "RECORD_TOO_LARGE", "CANCELLED", "SERVER_BUSY", "INTERNAL"] },
        "retryable": { "type": "boolean" },
        "message": { "type": "string", "minLength": 1, "maxLength": 128 }
      }
    }
  }
} as const;
