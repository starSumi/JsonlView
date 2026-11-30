export const readThreadRequestSchema = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "urn:jsonlview:read-thread-request:v1",
  "title": "JsonlView read thread request v1",
  "type": "object",
  "additionalProperties": false,
  "required": ["schema", "requestId", "session"],
  "properties": {
    "schema": { "const": "jsonlview.read-thread.request.v1" },
    "requestId": { "type": "string", "minLength": 1, "maxLength": 128, "pattern": "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$" },
    "session": {
      "type": "object",
      "additionalProperties": false,
      "required": ["providerId", "sourceId", "nativeId"],
      "properties": {
        "providerId": { "const": "codex" },
        "sourceId": { "type": "string", "minLength": 1, "maxLength": 128, "pattern": "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$" },
        "nativeId": { "type": "string", "minLength": 1, "maxLength": 256, "pattern": "^[^\\u0000-\\u001F\\u007F/\\\\]{1,256}$" }
      }
    },
    "cursor": { "type": "string", "pattern": "^[A-Za-z0-9_-]{43}$" },
    "turnLimit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 5 },
    "maxOutputCharsPerItem": { "type": "integer", "minimum": 64, "maximum": 32000, "default": 4000 },
    "includeToolOutput": { "type": "boolean", "default": false }
  }
} as const;
export const readThreadResultSchema = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "urn:jsonlview:read-thread-result:v1",
  "title": "JsonlView read thread result v1",
  "oneOf": [
    { "$ref": "#/$defs/success" },
    { "$ref": "#/$defs/failure" }
  ],
  "$defs": {
    "locator": {
      "type": "object",
      "additionalProperties": false,
      "required": ["byteStart", "byteEndExclusive", "byteSpace", "ordinal"],
      "properties": {
        "byteStart": { "type": "string", "pattern": "^(0|[1-9][0-9]*)$", "maxLength": 20 },
        "byteEndExclusive": { "type": "string", "pattern": "^(0|[1-9][0-9]*)$", "maxLength": 20 },
        "byteSpace": { "enum": ["physical", "decoded"] },
        "ordinal": { "type": ["string", "null"], "pattern": "^(0|[1-9][0-9]*)$", "maxLength": 20 }
      }
    },
    "record": {
      "type": "object",
      "additionalProperties": false,
      "required": ["kind", "toolOutputOmitted", "textTruncated", "locator"],
      "properties": {
        "kind": { "enum": ["user-message", "assistant-message", "tool-call", "tool-result", "public-event", "unknown"] },
        "role": { "enum": ["user", "assistant", "tool", "unknown"] },
        "toolName": { "type": "string", "maxLength": 128 },
        "text": { "type": "string", "maxLength": 32000 },
        "toolOutputOmitted": { "type": "boolean" },
        "textTruncated": { "type": "boolean" },
        "locator": { "$ref": "#/$defs/locator" }
      }
    },
    "turn": {
      "type": "object",
      "additionalProperties": false,
      "required": ["turnId", "ordinal", "state", "boundaryConfidence", "records"],
      "properties": {
        "turnId": { "type": ["string", "null"], "maxLength": 128 },
        "ordinal": { "type": ["string", "null"], "pattern": "^(0|[1-9][0-9]*)$", "maxLength": 20 },
        "state": { "enum": ["complete", "failed", "incomplete", "unknown"] },
        "boundaryConfidence": { "enum": ["explicit", "provider-fallback", "unknown"] },
        "records": { "type": "array", "maxItems": 512, "items": { "$ref": "#/$defs/record" } }
      }
    },
    "snapshot": {
      "type": "object",
      "additionalProperties": false,
      "required": ["providerId", "sourceId", "nativeId", "generation", "snapshotId", "storageKind", "byteSpace", "observedSizeBytes", "observedAtMs", "consistency"],
      "properties": {
        "providerId": { "const": "codex" },
        "sourceId": { "type": "string", "minLength": 1, "maxLength": 128 },
        "nativeId": { "type": "string", "minLength": 1, "maxLength": 256 },
        "generation": { "type": "string", "minLength": 1, "maxLength": 128 },
        "snapshotId": { "type": "string", "minLength": 1, "maxLength": 128 },
        "storageKind": { "enum": ["jsonl", "jsonl.zst"] },
        "byteSpace": { "enum": ["physical", "decoded"] },
        "observedSizeBytes": { "type": "string", "pattern": "^(0|[1-9][0-9]*)$", "maxLength": 20 },
        "observedAtMs": { "type": "integer", "minimum": 0, "maximum": 9007199254740991 },
        "consistency": { "const": "observed-metadata" }
      }
    },
    "success": {
      "type": "object",
      "additionalProperties": false,
      "required": ["schema", "requestId", "status", "data", "error"],
      "properties": {
        "schema": { "const": "jsonlview.read-thread.result.v1" },
        "requestId": { "type": "string", "minLength": 1, "maxLength": 128 },
        "status": { "enum": ["complete", "partial"] },
        "data": {
          "type": "object",
          "additionalProperties": false,
          "required": ["snapshot", "turns", "nextCursor", "truncatedBy", "examinedBytes"],
          "properties": {
            "snapshot": { "$ref": "#/$defs/snapshot" },
            "turns": { "type": "array", "maxItems": 50, "items": { "$ref": "#/$defs/turn" } },
            "nextCursor": { "type": ["string", "null"], "pattern": "^[A-Za-z0-9_-]{43}$" },
            "truncatedBy": { "enum": ["none", "turn-limit", "scan-budget", "output-budget", "source-end"] },
            "examinedBytes": { "type": "string", "pattern": "^(0|[1-9][0-9]*)$", "maxLength": 20 }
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
        "schema": { "const": "jsonlview.read-thread.result.v1" },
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
