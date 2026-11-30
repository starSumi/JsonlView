---
id: "091-session-catalog-and-mcp-operations"
path: "docs/decisions/091-session-catalog-and-mcp-operations.md"
title: "Bounded Session Catalog and MCP Operations"
kind: "decision"
status: "accepted"
owner: "product"
tags: ["mcp", "authorization", "session-catalog", "operations", "native"]
evidence: ["source:packages/mcp-server/src/session-catalog", "source:src/extension/mcp/register-session-tools.ts", "source:native/jsonl-core/src/metadata_path_lease.rs", "test/infrastructure/session-catalog", "test/extension/mcp/session-tools-adapter.test.ts", "test/extension/mcp/register-session-tools.test.ts", "packages/mcp-server/test/session-stdio.test.mjs"]
revisit: "when qualifying another OS/filesystem, active WAL storage, provider schema, or an external Host-owned MCP transport"
rollback: "remove session tool registrations, commands and Ops view; stop the owners to revoke grants and cursors; retain legacy file tools and provider files"
---
# ADR-091: Bounded Session Catalog and MCP Operations

## Pressure and invariant

An external MCP client needs to discover session identities before requesting
bounded public turns. Directory registration, metadata titles and message
contents have different disclosure costs. Session storage remains provider-owned
and must never be repaired, copied, checkpointed or written by this reader.
An observation view must distinguish an owned runtime from an external process
whose lifecycle the Host cannot observe.

## Owners and decisions

The existing package owns JSON-RPC framing, one queue, deadlines, schemas and
serialization. Its `session-catalog` subtree owns deterministic application ports,
reader and provider adapter. Root application/engine/infrastructure modules are
facades to that implementation. The extension owns Host grants and UI; provider
adapters cannot read VS Code settings. This preserves the private CLI and legacy
file tools in ADR-084 without adding a listener or another protocol server.

O-01: Host access reuses an explicitly configured Codex Navigator source identity
and root, but requires a separate local grant for this Host session. The native
picker offers `metadata`, `metadata-with-title` and `content`, followed by an
explicit confirmation. Registration alone confers no MCP access. Restricted Mode,
source changes, exclusions, revoke and shutdown prevent publication and invalidate
dependent runtimes and cursors. No grant is persisted. The built-in inspection
command sends requests through the canonical handler and queue and shows the
bounded JSON result. It does not create an external transport.

The primary product surface was the existing V3 AppShell. In the original
decision, its left **MCP & diagnostics** drawer exposed separate Host grant,
revoke and inspection actions alongside MCP observations and reader diagnostics.
The current workspace split names that access and observation surface
**MCP Operations** and keeps **Reader diagnostics** separate; see
[Studio Resource Workspaces](../designs/studio-workspace-tabs.md). Agent Sessions
handles source registration, browsing and direct session opens. The Host owns
the native confirmation picker/modal and resolves source identity, grant level
and command. The former native Navigator views were removed during the SPA
migration. Retained navigation commands open Agent Sessions in the SPA; no
native Navigator view is registered.
The native Show MCP Operations and Refresh MCP Operations commands both open
the current MCP Operations workspace.
The current reader's typed, correlated DocumentController bridge supplies the
snapshot and fixed action outcomes. It does not create another message bus,
runtime, grant owner or scheduler. Opening the drawer reads in-memory state.
Leaving it stops observation requests and lets explicit Host actions finish.
Closing and reopening either side pane keeps the existing reader/query draft,
detail selection and global drop controller.

O-02: the supported external-client entry is the existing private stdio CLI with
repeatable `--session-source <id> <level> <absolute-codex-root>` arguments (up to
16). This is an explicit capability for one process, independent of Host grants.
No default root, cwd, environment discovery or tool-supplied path grants access.
Launch arguments can be visible to local process inspection. Stop/EOF/restart
revokes process capabilities and clears continuation state. Library callers supply
their own owned artifact location for the qualified metadata lease factory.

O-03: Ops observes only the runtime owned by this extension Host. The Host
inspection runtime uses transport `none`; external stdio is `not-owned` and
`unknown`. Opening Ops neither scans processes nor starts or reconnects a runtime.
The memory ring holds at most 500 fixed-shape events; 100 are projected per page.
No arbitrary tool name, error text, source path, prompt, token or tool body enters
Ops. Replies reuse the product envelope fields and add an explicit typed detail
reply. Late generations and evicted details cannot resurrect an event.

## Provider qualification and physical identity

O-04 initially qualifies only the tested Windows x64 filesystem/native ABI
combination, ordinary local `state_5.sqlite` rollback-journal databases and the
checked `threads` schema (user version 0 or 5). Required typed columns are `id`
(TEXT primary key), `rollout_path`, `title`, `updated_at`, and `archived`; optional
`updated_at_ms` must be INTEGER. Unknown versions/schema fail with
`UNSUPPORTED_PROVIDER`. Missing, busy, corrupt, WAL/SHM/journal-bearing or
unqualified sources fail with `SOURCE_UNAVAILABLE`, never an empty successful
catalog. A separate state root outside the explicit Codex root is unqualified.
No directory names, mtimes or transcript snippets substitute for provider fields.

Node SQLite accepts a pathname, not an existing descriptor. Therefore this adapter
requires the existing native owner to hold a Windows read-only path-chain lease
before final containment/descriptor verification and before constructing SQLite.
The lease denies write/delete access to the canonical leaf and every canonical
ancestor, rejects reparse ancestors and holds those handles through SQLite close.
It is a mandatory safety prerequisite for this adapter, separate from optional
native read acceleration. Missing ABI/capability, conflict or an unsupported
platform fails closed with no fallback to an unleased SQLite pathname. The CLI
build stages the exact addon and its SHA-256 identity inside `dist/native`; runtime
does not walk to another checkout. Host loading uses its own extension artifact.

SQLite uses read-only mode, `query_only`, memory temporary storage and exclusive
locking before schema access; it never enables `immutable`, writes a journal,
checkpoints or copies the database. The native lease may briefly block a new
provider writer or directory replacement; an already active writer prevents
admission. Use an inactive, qualified source. WAL remains explicitly unavailable.
Platform qualification needs real leaf/ancestor/reparse/alias/writer probes and
an end-to-end built-child catalog/read test, not mocked sharing flags.

## Public results, budgets and continuation

Ordinary list requires metadata. Titles and title search require the title level;
titles come only from the provider field, are untrusted, and are limited to 240
Unicode scalar values. A missing title is null, without transcript fallback.
Read requires content. Ordinary public user/assistant messages are included;
`includeToolOutput` controls only tool-result bodies. System/developer/analysis,
reasoning and tool arguments are always omitted. Unknown records retain physical
references without inventing text or completion.

The reader scans backward over bounded asynchronous blocks and returns whole
turns in chronological order within each newest-first page. Physical record
locators include the line delimiter; they are not interchangeable with the
existing content-only RecordRef. Unknown global ordinals remain null. An older
indivisible turn cannot erase newer completed turns: the page returns those turns
with an exact continuation before its oldest included turn. A single turn that
cannot fit returns nonretryable `RECORD_TOO_LARGE`, without a stationary cursor.

Cursor tokens are random, server-side, bounded to 256 entries and five minutes,
and bind principal, scope revision, source/session, profile revision, query/options
and observed snapshot. Every consumed catalog row advances its internal keyset,
including rows whose unsafe ID is omitted from public results. Publication repeats
authorization and source checks; handle release is unconditional. Stop retains
actual occupied work slots until the underlying read settles, then closes adapters.

Budgets are 64 MiB source/1 MiB physical record, 256 KiB list/512 KiB read result,
10,000 examined candidate rows, and the queue's shared request deadline. The SQL
row limit is not an SQLite VM instruction or execution-time limit. SQLite's timeout
only bounds lock waiting; representative cold-cache/cancellation performance remains
a distinct qualification gate. No representative latency claim follows from unit
fixtures or a successful build.

## Compatibility, validation and rollback

Unsupported compressed archives map to the existing `UNSUPPORTED_PROVIDER` code.
The product retains its three wire profiles; SDK 1.x `Client` exercises legacy
initialization while the SDK `Protocol`/stdio base exercises the stateless profile.
This does not assert that SDK 1.x implements that profile's lifecycle.

Tests cover authorization before I/O, revocation before publication, snapshot
changes, UTF-8/CRLF locators, whole-turn continuation, strict error mapping,
read-only filesystem manifests, real package-built stdio and composed Host handlers.
The Host tests mock native VS Code UI APIs; they do not prove installation,
reload, rendered Webview behavior or human acceptance. Those gates pin the exact
candidate separately. Non-Windows, active WAL, archive/native acceleration and
remote publication remain outside qualified claims.

Rollback stops Host/CLI owners, clears in-memory grants/cursors/observations, and
removes the new tool/command/view contributions. Provider storage and existing
file tools require no migration or recovery. No public package version changes,
network listeners or persistent grants are introduced.
The standalone package build preserves legacy file-tool compatibility when this
capability is unavailable: it removes stale owned staging outputs and omits the
unqualified addon. Session metadata calls then fail closed with
`SOURCE_UNAVAILABLE`; portable file tools remain usable. The package carries an
exact qualified addon and hash identity when available. Queue-full and total
deadline failures for session tools use their application error envelopes;
legacy tools retain their established JSON-RPC error surface. Ops records one
terminal outcome after canonical response shaping or cancellation suppression,
including queue wait. Response bytes describe the finalized response, without
claiming transport delivery acknowledgement. Unsafe provider state marks the
owned runtime degraded until a successful operation proves recovery. Queue-full
and budget-exhaustion outcomes also degrade readiness; invalid consumer input,
permission denial and cancellation do not clear a prior degraded state.
