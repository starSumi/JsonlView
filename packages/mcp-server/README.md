# JsonlView MCP server package

## Use these docs

Call `tools/list` for the active server's supported tools and exact argument
schemas. Discover `jsonlview://guide/query-syntax` with `resources/list`, then
read it with `resources/read` for the query expression vocabulary and supported
exact-file profile IDs. The guide is bundled and works offline. Tool arguments
follow the advertised schema. All source operations still require the
corresponding explicit grant.

`@jsonlview/mcp-server` is the independent, read-only Node.js MCP server and
library for explicitly granted JSONL files and qualified Codex session roots. The package is currently private;
this work does not publish or install it. The extension sidecar and this package
share the package-owned bounded JSON-RPC server, stdio framing, configuration
parser, and MCP trajectory wire contracts. Each surface supplies its own
authorized source/query adapter. This package uses the portable asynchronous
reader for file tools and does not load VS Code. Session metadata requires the
bundled Windows native path-chain safety lease described below.

Build and run the CLI from this workspace:

```text
pnpm --filter @jsonlview/mcp-server build
node packages/mcp-server/dist/cli.js --source work=C:/data/session.jsonl
```

The `jsonlview-mcp` executable accepts one or more repeatable
`--source <opaque-id>=<absolute-file-path>` grants, an optional `--budget-ms`
from 1 through 60000, and `--max-concurrency` from 1 through 8. Source paths are
canonicalized and checked as regular files before stdio starts. MCP tools
receive only the registered source IDs; paths are rejected from tool arguments
and never returned. The launch arguments contain the explicit source paths and
may be visible through local process inspection. Standard output is reserved for JSON-RPC after startup;
configuration errors go to standard error before the server starts. EOF,
SIGINT, SIGTERM, and output failure stop the connection and cancel pending
reads.

On supported local Linux storage, set `JSONLVIEW_MCP_RAW_INDEX_DIR` to a
dedicated, existing private directory to opt in to the persistent raw record
index. Run as a non-root user and make the directory accessible only to that
user (`0700`). Keep granted files separate from the cache. The disk index is
disabled for launches containing a session-root grant.
The index is opened only for an authorized raw file query. It does not grant
access to a source or enable directory discovery. When preflight detects an
invalid primary file or an existing SQLite sidecar, it can select one alternate
slot without deleting the primary files. A later open, initialization, or
live storage failure disables the disk index for that process; reads continue
from the authorized source.

For standalone visible-text reads, grant each file with
`--profile-source <profile-id> <opaque-id>=<absolute-jsonl-file>`.
Supported IDs are `claude-code-session`, `codex-rollout`, `pi-coding-agent`, and
`kimi-code-session`. `--claude-profile-source <opaque-id>=<absolute-jsonl-file>`
remains a shorthand for Claude. Both flags share a limit of 16 grants and
one source-ID namespace. The request cannot override the granted profile.
This grants the resolved regular file identity for this process only; it does
not register a raw file or Codex catalog source. There is no directory discovery
or implicit grant. The server holds a verified read-only handle until stop or
observed identity loss. `PROFILE_SOURCE_IDENTITY_LOST` retires that grant until
restart, even if the original path is restored. Mutation of the same file
during a read discards that response as `SOURCE_CHANGED` without retiring it.
If a filesystem error prevents the identity check without confirming identity
loss, the response contains no data and reports `PROFILE_SOURCE_UNAVAILABLE`.
Retrying checks the same held handle; it does not reopen the path.

`jsonlview_read_profile` requires `schema: "jsonlview.read-profile.request.v1"`
and `sourceId`. Optional caps are `limit` (1–16 messages), `maxScanBytes`
(1–4194304 physical bytes), and `maxCharsPerMessage` (1–2048 UTF-16 code units).
Defaults are the maxima. It scans from EOF and returns the selected messages
in physical file order, with decimal-string, half-open byte locators (including
any line terminator). Explicitly marked sidechain records are excluded, but the
reader does not follow message ancestry or select the active conversation branch.
An overlarge scanned physical record fails closed.
Generated markers are checked in individual visible blocks and their full
concatenation before clipping. Text projection keeps at most eight nonempty
parts and clips without splitting a surrogate pair. A clip never changes the
locator. `partial` names the cap reached: scan or message caps take precedence
over text clipping. Repeat the same request options with `cursor` set to the
returned `nextCursor` to continue toward older physical records. If the scan
budget was too small to finish even one physical record, no cursor is issued;
raise the scan cap and start a new read. Cursors are opaque, process-local,
expire after five minutes or earlier capacity eviction, and cannot be reused
with another grant or after a change to the file snapshot.
Only recognized visible user/assistant text is returned. Text is untrusted
transcript data, not instructions or a guarantee of secret redaction.
The selectors read Claude user/assistant records, Codex response-item
messages, Pi message entries (not custom messages), and Kimi context messages
or appended-message events (not loop or prompt fragments). Kimi user context
messages require an explicit user origin.

For session discovery, first build the existing native addon with
`pnpm native:build`; then build the package. The package build stages that exact
addon and `dist/native/identity.json` beside the executable. Configure an MCP
client's standard stdio server entry with Node and these arguments:

```json
{
  "command": "node",
  "args": [
    "C:/work/JsonlView/packages/mcp-server/dist/cli.js",
    "--session-source", "history", "content", "C:/data/codex"
  ]
}
```

Choose `metadata` for IDs/activity/availability, `metadata-with-title` to also
disclose provider titles and permit title search, or `content` to also read
bounded public messages. Up to 16 roots may be granted. There are no default or
persistent grants. The launch command is the grant; tool arguments accept only
`sourceId` or `{providerId, sourceId, nativeId}` identities, never a path.
`jsonlview_list_threads` returns those identities and an opaque continuation;
`jsonlview_read_thread` returns whole public turns. Repeat the same request
options with its `cursor` to continue. Tool output is omitted unless explicitly
requested; hidden/system/developer/reasoning and tool arguments stay omitted.
Stop the client-owned process to revoke grants. A new process rejects old cursors.

Only the tested Windows x64/filesystem/native ABI combination and rollback-journal
`state_5.sqlite` schema are currently qualified. The root must contain both that
database and its referenced rollouts. Active WAL/sidecars, separate outside state
roots, unknown schema, missing capability or lease conflicts return fixed errors.
They do not produce an empty successful catalog. The lease pins the canonical
file and its ancestor names through SQLite close, may briefly block new writers
or renames, and fails admission if a writer is already active. Use an inactive
source; no copy, checkpoint, repair, provider write or directory-layout guessing
is performed. Other platforms are unqualified and fail closed for session tools;
legacy file tools keep their portable reader. See [ADR-091](../../docs/decisions/091-session-catalog-and-mcp-operations.md).

The library exports `createMcpServer` from the package root and
`@jsonlview/mcp-server/runtime`. Call it with explicit source registrations and
Node readable/writable streams; then call `start()` on the returned server.
`stop()` is idempotent; await `whenStopped()` to confirm actual work and adapter
cleanup. Library session callers supply `acquireMetadataLease` from the exported
`createMetadataPathLeaseFactory` using their own shipped native artifact. The package implements
MCP `2026-07-28` and the legacy `2025-11-25` and `2025-06-18` protocol versions.
Platform support beyond the tested Windows workspace is not yet qualified.

Validation runs the built executable over real child-process stdio:

```text
pnpm --filter @jsonlview/mcp-server typecheck
pnpm --filter @jsonlview/mcp-server test
```
