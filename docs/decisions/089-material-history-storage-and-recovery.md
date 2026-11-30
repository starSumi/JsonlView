---
id: "089-material-history-storage-and-recovery"
path: "docs/decisions/089-material-history-storage-and-recovery.md"
title: "Material History Storage and Recovery"
kind: "decision"
status: "accepted"
owner: "product"
tags: ["history", "storage", "recovery", "save-as"]
evidence: ["source:src/extension/materials/native-service.ts", "source:src/extension/materials/lock-capability-probe.ts", "test:test/extension/materials/native-service.test.ts", "test:test/extension/materials/sqlite-store.test.ts", "test:test/extension/materials/lock-capability-probe.test.ts"]
revisit: "before exposing material deletion, cleanup, continuation, migration, or broader filesystem support"
rollback: "disable new material writes while preserving the database, blobs, unresolved operations, source references, saved destinations, and Collections state"
---
# ADR-089: Material History Storage and Recovery

## Pressure and workload boundary

Importing a local JSONL/NDJSON file through the workbench must continue to open
the original file. It also needs a distinct Import-context history entry and
visible Save As guidance in the reader. That entry is a reference to the
original, not an unsaved copy or backup. Bounded pasted content is a separate
managed copy. Ordinary registered-file/session opens do not acquire Import
provenance by filename or timing.

This decision narrows ADR-088's durable-history gate to the local VS Code
extension host. The current evidence describes 0..10,000 physical records for
inline input, at most 1,048,576 UTF-8 bytes for that input, metadata-only
source references to arbitrarily larger original files, and a Save As flow
which must not rebind the active reader. Real daily import rate, history
working-set size, source-size distribution, mutation latency, and sudden
power-loss behavior are unknown. No benchmark or quota observation is claimed.

The supported first target is a local extension-host filesystem with working
SQLite locking and same-directory no-replace publication. Remote or network
storage is unsupported until separately demonstrated. Storage lives under the
VS Code extension's owned global storage URI, never beside a source file or in
the workspace. It is not a backup service and does not protect against disk,
profile, or device loss.

## Decision

This decision accepts the bounded local implementation below, not the entire
future lifecycle described in this record. The enabled surface is durable
History list/open, references to the exact authorized original, exact-byte
managed paste up to 1 MiB, and non-rebinding Save As. Startup enables this path
only for a local extension host with file-backed global storage after a real
child-process lock-capability probe; all file actions still require current
workspace trust and source authorization. Otherwise Import remains a temporary
preview. Ambiguous or conflicting operations remain charged and
recovery-required, without automatic publication or deletion.

Material deletion, receipt/copy-fact clearing, explicit stage cleanup,
continuation of a prepared Save As stage, schema migration, remote/network
storage, and a generalized recovery-management UI/API are not exposed. Reaching
the operation or byte caps can therefore stop new persistence until a later
management surface exists. No complete M01-M32 matrix, power-loss durability,
performance result, or cross-platform filesystem matrix is claimed by this decision.

Use a new material-owned `history.sqlite` plus an owned `blobs/` directory.
Keep Catalog and Collections files, schemas, journal owners, migrations and
rollback independent. Do not add material tables to Collections or consolidate
stores in this milestone. SQLite owns material metadata and operation receipts;
the blob directory owns only bounded pasted-content bytes. A source reference
stores the canonical URI and a bounded observed identity, never source bytes or
authorization. A user-chosen Save As destination is an independent saved-copy
fact and never replaces the material's source binding.

The initial persisted-input profile is deliberately limited to the existing
inline v1 contract: strict UTF-8/JSONL validation, at most 1 MiB and 10,000
records per managed item. Admit at most 20 committed, reserved, staged, or
recovery-required managed items and at most 20 MiB of their combined bytes.
Count staged and unresolved bytes until verified cleanup. Permit at most 1,000
source-reference entries, 10,000 operation rows, 10,000 saved-copy fact rows,
one active accepted mutation globally, four additional in-memory queued
mutations per extension host, one unfinished Save As, at most 1 GiB total
reserved/staged/recovery-required Save As bytes, and a 64 MiB main database.
These are a deliberately smaller initial cap than V3's proposed 100-item/2-GiB
envelope, not measured optimal limits; chunked input remains deferred to a
separately measured and reviewed version. Queued operations have no durable
intent until they acquire the mutation gate; disposal cancels them without a
file effect. The Save As byte reservation is charged from source observation
through verified publication or verified cleanup; an unknown published target
remains fully charged until reconciled. A verified destination is user-owned
output and leaves the internal staging budget. Capacity refusal preserves
existing data. Future explicit history/recovery management must not add LRU/FIFO
eviction, journal deletion, or implicit conversion to a reference.
When a cap is reached, the current UI reports refusal and preserves existing
data; it does not offer deletion or receipt retirement.

The main database uses verified 4,096-byte pages and `max_page_count=16384`.
This 64-MiB main-page cap does not include WAL, journals or temporary files.
Each material's historical verified-copy aggregate is at most 10,000; the
global aggregate uses a checked signed 64-bit integer without Number rounding.
Future explicit copy-fact clearing and material deletion must never decrease
either historical aggregate or remove saved outputs.

At 10,000 operation rows, new persistence pauses. Receipt retirement and
copy-fact clearing are future management operations and are not currently
available. If added, a terminal operation may be retired only after its result
is acknowledged by the exact live view and connection epoch, it has no
unresolved filesystem effect, and its durable material/saved-copy facts have
been copied into their owning rows. Unacknowledged or unresolved operations
must remain uncleared. A retired ID must never be submitted as new work; stale
requests from a prior view/connection must be rejected before mutation.

Operation IDs use standard Host-issued `crypto.randomUUID()`. Before new
admission, the Host validates the request and computes its canonical payload
digest. An in-memory ticket binds that ID to the exact live view, Host-owned
view ID, current connection object and epoch UUID, operation kind, digest and
frozen selected identity. At most five tickets exist per Host. Queued tickets
have no durable intent. View disposal, epoch replacement or pre-intent
cancellation invalidates them; restart never restores them.

An extant operation ID with the same digest queries its existing outcome and
never executes again; another digest conflicts. An absent ID requires its
exact current ticket before accepted intent, including after receipt retirement.
Unknown or retired client-supplied IDs cannot create new work. Allocation checks
extant rows and tickets for collisions without inventing a custom UUID encoding
or claiming mathematically impossible random reuse. A committed intent is
looked up before ticket consumption is retried after an uncertain response.

Receipt ACK requires an actual Host delivery binding to the exact current live
view and epoch. A recovered receipt can be delivered and acknowledged in a
new view without issuing a new mutation ticket. Eligible terminal acknowledged
rows may be explicitly retired by a future management API in a short
transaction, retaining material and copy facts; unknown IDs must then fail the
ticket rule. No unbounded tombstone set or implicit receipt eviction is introduced.

The first runtime adapter has one in-process mutation queue (one active plus
four waiting) and one mutation owner across extension-host processes. A queued
operation remains in memory and has no accepted receipt or filesystem effect.
It uses a dedicated SQLite lock database in rollback-journal mode. A writer
holds one `BEGIN IMMEDIATE` transaction while a bounded filesystem effect is
active. It never writes a lock-database page or commits that gate transaction;
release uses `ROLLBACK`, so live shared readers cannot block a writer commit.
This lock-only database transaction is the explicit exception to the
material-operation rule against holding a data transaction over I/O. The
persisted material database is never held in a long transaction during file
I/O. This is a kernel-backed SQLite lock, not an expiring timestamp lease; a
second host returns a bounded `busy` result and never steals ownership by age.
The lock must be acquired before recovery or a new effect. SQLite WAL is used
for the material database with `synchronous=FULL` and foreign keys. Since
`DatabaseSync` is synchronous, both databases use `timeout=0`; lock acquisition
retries asynchronously every 10 ms for at most 250 ms, then returns `busy`. No
database call may wait synchronously on a lock. A startup probe must establish
the configured path is supported and the lock is effective between two
processes; otherwise persistence is disabled and the existing temporary
preview remains available.

Managed-blob readers execute `BEGIN` and fully step
`SELECT marker FROM lock_anchor WHERE singleton=1` to establish a shared lock
before identity lookup. They hold that shared transaction in the lock database from
identity lookup until the source handle closes (for an editor document, through
document disposal). Managed-blob deletion uses `BEGIN EXCLUSIVE`, which blocks
new readers and waits for existing readers; it retries asynchronously for at
most 250 ms then returns `busy` without tombstoning or unlinking. Once exclusive
ownership is held, mark the row delete-pending in a short material transaction,
unlink only the recorded identity, verify absence, commit metadata cleanup and
release the lock. A killed reader releases its SQLite shared lock with process
exit. These read/delete locks are local-filesystem contracts and require the
same cross-process fault probe as the writer gate.

Deletion takes the EXCLUSIVE gate from the start; it never holds a normal
IMMEDIATE gate on another connection and then attempts an upgrade. All gate
and reader transactions end with `ROLLBACK`; only the short bootstrap commits.

The schema is private and versioned using `PRAGMA application_id = 1247169864`
(`JVMH` owner marker) and `PRAGMA user_version = 1`. Both values must match
`store_meta`'s singleton owner marker and schema version on every open; any
partial, unknown, or mismatched state stops writes without recreating or
resetting data. Version 1 contains:

| Table | Required fields and invariant |
| --- | --- |
| `store_meta` | singleton owner/schema marker, checked history revision, nondecreasing verified-copy total and creation time; product-owned values only |
| `materials` | opaque material UUID, positive canonical decimal-string revision, constrained storage/origin/lifecycle, bounded display label, mutually exclusive reference URI/observation or owned blob identity/length/digest, historical creation UUID without a receipt FK, verified-copy aggregate and timestamps |
| `operations` | unique operation ID, fixed operation kind/state/outcome enums, Host-computed payload digest, selected material ID/revision where relevant, nonnegative reserved managed-item/managed-byte/Save-As-byte counts, exact operation-derived stage URI plus canonical target URI persisted before creation, paired device/inode identity once observed, acknowledged flag, bounded timestamps; no credentials or source content |
| `saved_copies` | historical operation UUID primary key without FK to prunable operations/materials, source material ID/revision, canonical destination URI, exact byte count, SHA-256, paired verified destination identity and immutable success time; a later editor-open failure does not clear success |

All foreign keys are enabled; no cascade may erase receipts or recovery rows.
The product adapter embeds the complete version-1 STRICT schema and compares
every stored table/index statement against that fixed allowlist. The material
schema has exactly the four tables above and `materials_history`,
`operations_recovery`, `saved_copies_material` indexes, with only their expected
primary-key autoindexes. The separate gate schema has one STRICT `lock_anchor`
table and singleton owner `jsonlview.material-history.lock`, using the same
JVMH marker and schema version. Extra tables, indexes, triggers or views fail
closed. Verify table/index/foreign-key descriptors, singleton values, integrity,
row shapes and aggregate quotas at open. Source observations and intent/result
JSON have bounded exact Host-private shapes, not arbitrary opaque metadata.

The full version-1 DDL freezes `CHECK` enums for material kind, origin and
lifecycle, operation kind/state/outcome, boolean flags, SHA-256 hex length,
canonical UUID/URI bounds, nonnegative sizes, paired device/inode fields,
reference-vs-blob field exclusivity, and Save-As reservation limits. `UNIQUE`
operation IDs and saved-copy primary keys prevent duplicate receipts without
preventing explicit receipt retirement. Application guards validate UTF-8 byte bounds and decimal identity
fields before SQL, while CHECK/UNIQUE/FOREIGN KEY constraints reject invalid
row products. The exact DDL text, expected indexes, application ID, and
`user_version` are checked against a fixed owner allowlist; no arbitrary
preexisting schema is adopted. Two-process first initialization uses the
bootstrap lock and a single schema transaction; a loser reopens and verifies
the winner's exact schema, or fails closed on the 250 ms lock bound. Version 1
ships without an automatic schema migration. A future
version must use ADR-062's schema-owned backup and cutover sequence: validate
the current allowlisted schema, create and verify a unique backup, migrate a
candidate in a separate file, validate rows/foreign keys/integrity and counts,
close and reopen the candidate, repeat validation, then publish with
recoverable no-replace cutover evidence. Interruption or mismatch preserves
both files and blocks writes.

History pages expose bounded metadata only. They do not serialize source bytes,
full file paths into UI diagnostics, or arbitrarily large record detail. The
existing file-open and source-authorization owners remain authoritative.

## Commit, concurrency, and recovery contract

Each mutating request has one stable operation ID and a Host-computed canonical
payload digest over the validated identity, origin and exact byte payload.
Same ID plus same digest returns its existing outcome; same ID with a different
digest is a conflict. Acquire the cross-process mutation gate, reconcile prior
unfinished effects, then use a short SQLite transaction to validate current
material revision, reserve aggregate quota, and commit the accepted intent
before any file creation or publication. Cancellation before accepted intent
has no durable effect. After accepted intent, cancellation settles the executor
and leaves a queryable known/unknown receipt; it never erases a committed fact.

For managed input, bind exact validated bytes by digest/length in the accepted
intent, exclusively create a random `.part` path, and record its filesystem
identity before writing. Stream the bounded bytes, flush the file, read it back,
and compare exact length and SHA-256. A short transaction then inserts the
material and terminal receipt and marks the operation committed. The owned blob
is retained under its immutable ID. If the process dies before file identity is
recorded, the path is ambiguous: keep it charged and require recovery; do not
adopt or delete it. A recorded file identity and exact digest permit recovery
to finish the same operation. A mismatched identity or digest remains
recovery-required until explicit verified cleanup.

For a source-reference import, persist only the existing Host-authorized source
identity and observed URI in one accepted-intent/receipt transaction. Dropping
or selecting a path does not create a new grant. Reopen reuses the established
authorization flow and re-observes the exact URI. Missing, changed, replaced,
or denied references remain unavailable/changed/denied; no path/name-based
rebind is allowed. The record is still useful as provenance but is not a byte
snapshot.

Save As freezes the selected `material_id` and revision, not the active editor.
The stored URI/identity is not authorization: before showing the native picker,
the Host resolves the exact selected reference through the existing source-open
and authorization owner and verifies its observation. After target selection,
reauthorize/reobserve that same selected revision before reading; immediately
before no-replace publication, reauthorize and reobserve again. Revocation,
identity change or replacement stops the copy. A managed-copy item uses only
its verified owned blob and shared reader lock. After the user chooses a
destination, canonicalize it, reject an existing file, source/alias, managed
vault target, or unsupported filesystem, then persist the operation intent,
the exact operation-derived sibling staging URI, and the 1 GiB maximum Save As
reservation before creating that path. Exclusive `wx` creation must succeed;
an existing stage path is a conflict. Immediately inspect the held stage
handle and persist its device/inode in a short transaction before writing the
first byte. A crash in that create-to-identity gap stays unknown and charged.
Copy with bounded streaming, preserve
exact bytes, and cap the first implementation at the existing raw-export limit
of 1 GiB. Compare the streamed source digest with a readback digest of the
staging file, and verify source identity before and after the copy. Persist the
staging file identity, verified digest and complete source observation in a
prepared-state transaction before publication. Publish with the existing
no-replace file-commit owner; do not fall back to overwrite semantics when the
filesystem lacks that capability. If the destination exists after a crash,
recovery records success only when the destination has that exact identity and
verified digest. A conflicting/unknown target is preserved and reported for
recovery. If only the verified temporary file remains, the current service does
not publish it and has no explicit continuation UI/API; it remains charged and
recovery-required. An unverified stage is found by its already-persisted
operation-derived path; if its identity was not recorded, retain and charge it.
There is no user cleanup API in the current release. Saving never changes the
source binding or removes the History item.

After process restart, acquire the mutation gate before bounded reconciliation.
Known-absent work may be settled failed and release its reservation. A verified
owned blob may complete the same operation. A committed receipt whose UI ACK
was lost is returned by the same operation ID. Unowned, mismatched, corrupt,
locked, or otherwise uncertain files remain charged and visible as
recovery-required; no blind retry, sweeping, or presumed atomicity across SQLite
and the filesystem. A corrupted database is retained with its sidecars and
recovery evidence; no silent reset or downgrade is permitted.

The following deletion behavior is a future contract; no deletion API or UI is
enabled by this release.

Deleting a source-reference entry affects only History metadata. Deleting a
managed item first records a cleanup intent. Remove its blob only after checking
exact stored file identity, no live readers, and no remaining material
references; verify absence before releasing quota. A crash after unlink is
reconciled as completed only when the same owned blob is absent. Unknown or
replaced files are retained. Cleanup never touches originals or Save As
destinations.

## Future lifecycle failure matrix

Every row is a future acceptance test against a temporary real database and
files, with a process-kill boundary where specified. These rows are not a claim
that the current bounded write path has passed the full matrix.

| ID | Injected boundary | Required restart/readback result |
| --- | --- | --- |
| M01 | Kill before accepted-intent commit | No file effect and no visible committed material |
| M02 | Kill after intent, before exclusive create | Reservation is reconciled as known absent; same ID cannot create a second operation |
| M03 | Kill after create, before file identity record | Ambiguous file and quota remain charged; no adoption/deletion |
| M04 | Kill during write, after identity record | Partial owned file is recognized; no material/receipt success; cleanup requires exact identity and verified absence |
| M05 | Disk full, permission denied, locked target, or flush failure | Existing history stays readable; partial effect is classified and retained/reconciled; no success receipt |
| M06 | Kill after bytes flushed/readback verified, before metadata commit | Same owned identity/digest recovers the same operation or remains explicitly recovery-required; no duplicate blob |
| M07 | Kill after metadata commit, before UI ACK/editor open | Exact committed receipt is returned by original operation ID; reader may fail independently |
| M08 | Replay operation ID with same/different digest | Same outcome/no extra effect; changed digest conflicts before effects |
| M09 | Two extension-host processes and two same-host requests mutate concurrently | In-process queue owns one active effect; cross-process lock admits one owner; contention returns busy after at most 250 ms without blocking the event loop |
| M10 | Owner process is killed while holding the writer lock; a second host initializes or recovers | Kernel lock releases on process exit; second host acquires it, recovers the accepted operation, and never timestamp-steals |
| M11 | First startup opens the absent lock/material DB from two processes simultaneously | One schema initialization wins; other verifies the exact schema or fails closed within the bound; no partial schema is adopted |
| M12 | Source deleted, replaced, same-name changed, or authorization revoked before picker, after picker, during copy, or before publish | Reference becomes unavailable/changed/denied; no automatic rebind; no bytes are read or published after failed reauthorization/reobservation |
| M13 | Save As target already exists, aliases source, is created during copy, or filesystem lacks no-replace support | No overwrite/fallback; user file remains unchanged; no false saved-copy receipt |
| M14 | Kill after Save As intent/path reservation but before temporary create | No temp file is assumed; reservation is reconciled as known absent after exact-path check |
| M15 | Kill after Save As exclusive temp create but before file identity record | Exact stage path remains charged and unknown; no adoption/deletion; explicit same-identity user cleanup is available |
| M16 | Kill during Save As copy or before flush/readback | Exact identified partial remains uncommitted; recovery verifies ownership and removes only that exact stage or preserves it as unknown |
| M17 | Kill after Save As flush/readback but before prepared-state commit | Recovery rechecks authorization/source observation and stage identity/hash; it prepares only if all exact proofs pass, otherwise retains the unknown stage |
| M18 | Kill after prepared-state commit but before hard-link publication | Recovery does not auto-complete; explicit user continuation can publish the verified exact stage with no-replace, or cancel and clean it |
| M19 | Kill after Save As publication, before receipt | Exact published identity/digest is recorded once; a different target occupant is preserved as conflict |
| M20 | Managed-item delete races an open reader; kill reader or deleter around tombstone/unlink | Shared reader lock blocks `BEGIN EXCLUSIVE`; deletion returns busy or waits for reader close; after exclusive acquisition, only exact owned bytes can be unlinked and quota releases after verified absence |
| M21 | Corrupt/mismatched `application_id`, `user_version`, store owner/schema, foreign key, WAL recovery, or interrupted initialization | SQLite may apply normal logical journal/WAL recovery; product does not byte-preserve sidecars, reset schema, drop logical rows, or enable writes after any failed allowlist/integrity check |
| M22 | Item/byte/reference/receipt/database cap reached, then user clears acknowledged metadata | New persistence pauses honestly; no unresolved receipt or file is removed; explicit cleanup frees only selected metadata and leaves destinations untouched |
| M23 | User cancels before and after accepted intent or before/after publication | Before intent: no effect. After intent: executor settles and returns known/unknown state without erasing a committed fact or retrying under a new ID |
| M24 | Managed blob deletion when reader remains alive beyond the wait bound | Delete returns busy within 250 ms, leaves row/blob/quota intact, and does not block the extension event loop |
| M25 | Live shared reader plus normal mutation and release | IMMEDIATE gate coexists with SHARED, and no-write ROLLBACK releases without reader disposal |
| M26 | Unknown/retired UUID, old view/epoch or disposed queued ticket | Rejected before accepted intent or effect |
| M27 | Intent committed before ticket consumption/response is lost | Existing operation lookup prevents a second effect |
| M28 | Restart and deliver recovered receipt | Only exact current delivery can ACK; no mutation ticket is created |
| M29 | Retire a successful operation | Material/copy facts and aggregates survive, without FK obstruction |
| M30 | Clear copy fact and replay old UUID | Aggregates unchanged, target untouched, DTO drops cleared receipt, no repeated effect |
| M31 | Cleanup/publication conflict at each stage identity boundary | Only exact owned identity may be removed; unknown effects stay charged |
| M32 | Extra trigger/index/table or invalid owner/schema/row | Open fails closed before writes |

Current enablement has narrower evidence: the startup probe creates separate
processes to verify writer exclusion, compatible managed readers, and exclusive
lock blocking on the actual local storage path. The focused Host suite covers
exact BOM/CRLF/multibyte managed bytes through restart,
authorization/epoch/cancellation boundaries, and
one child-process kill after a managed stage is flushed and identified but
before metadata commit. It does not pass or claim all M01-M32 rows, all local
operating systems/filesystems, arbitrary process-kill windows, or power-loss,
hardware-cache, network-filesystem, or profile-loss durability. The full matrix
remains a gate before exposing the future lifecycle operations listed above.

## Alternatives and operational cost

Session Memento plus a system-temp preview is the current temporary behavior;
it loses durable History on host restart and is not sufficient. Reusing the
Collections DB would couple independent schemas and its existing mutation
journal. One SQLite DB with a long transaction over blob writes would block
ordinary metadata writers and checkpoints. An expiring database lease cannot
fence a paused old process. The separate lock database adds one private local
file but leaves the material DB transactions short and lets SQLite release the
kernel lock when a process exits. These trade-offs require the two-process
probe above; lock semantics are not inferred from the filename.

## Revisit and rollback

Revisit the caps using sanitized aggregate usage, the supported extension-host
and filesystem matrix, and measured busy/recovery times before raising them or
enabling chunked input. Revisit the lock owner if remote/network storage is
required. Revisit store consolidation only with a measurable operational need
and a separately reviewed backup/readback, migration, concurrent-writer,
crash-recovery and rollback contract.

If any write, lock, quota or integrity invariant fails, disable new durable
writes and expose temporary/unavailable status while leaving the existing
reader and Import path functional. Preserve logical database records, blobs,
unknown operations, original sources, saved destinations, authorization state
and Collections metadata. Rollback must not delete or downgrade user data.
