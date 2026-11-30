---
id: "002-generations-and-follow"
path: "docs/decisions/002-generations-and-follow.md"
title: "Generations And Follow Handoff"
kind: "decision"
status: "accepted"
owner: "product"
tags: ["follow","generations","lifecycle"]
evidence: []
revisit: "when source refresh or follow semantics change"
rollback: "supersede ADR-002 and restore prior lifecycle behavior"
---
# ADR-002: Generations And Follow Handoff

Status: accepted

## Pressure

Codex, Claude, and application logs may be written while they are being read.
In-place mutation would make byte references and Webview rows disagree.

## Invariant

Every public reference, request, and response belongs to one source identity and
generation. An old usable page remains visible until a verified new generation
is ready.

## Owner

`src/extension/` owns lifecycle and message delivery. `src/engine/` owns
snapshot identity and bounded refresh classification. The Webview owns only
rendered state.

## Alternatives

- Clear and reload on every file event: rejected because it causes flicker and
  exposes empty intermediate state.
- Extend old references in place: rejected because offsets become ambiguous
  after append, truncate, or rewrite.

## Probe

Exercise pure append, partial-tail append, truncate, same-size rewrite, replace,
delete, cancellation, and stale response delivery. Verify old references are
either retained for the old snapshot or rejected explicitly.

## Decision

Debounce filesystem hints, classify the current source, build a new snapshot
in the background, and atomically publish it. Truncate, replace, and delete
advance lifecycle state instead of inheriting append semantics. Append
classification is a proof, not a watcher guess: the engine keeps a full
SHA-256 digest of the original byte range. Small files establish that digest
before the engine is returned; large files defer the O(n) digest until an exact
refresh or snapshot guard needs it, so first-page work is not gated by a cold
full-file read. If a write overlaps that baseline, the result is `unknown` and
bounded Follow recovery waits for two quiet, same-identity, growing probes.
When the old generation has an exact baseline, recovery additionally proves
append/unchanged before adoption. When a large generation never obtained that
baseline, recovery does not claim append semantics: it opens a new generation
as a full stable resync, checks that candidate for a quiet unchanged snapshot,
and publishes it atomically only after those checks pass. Same-size or
non-growing changes stop with a Rebuild prompt. The old engine is latched after
a confirmed content mismatch so staged offsets cannot be reused.

The versioned IPC envelope also carries an optional monotonic lifecycle epoch.
Epoch-bearing `OPENED` messages are accepted only when they are newer than the
current epoch (or the same epoch and generation); other responses must match the
active epoch. Legacy envelopes without an epoch remain generation-bound for
backward compatibility.

With Follow off, a verified append keeps the old generation interactive for
read-only row queries and detail hydration. In-flight reads stay correlated
rather than being cancelled on each append hint. Each read rechecks the old
byte range against its stable fingerprint; it never adopts new records until
Rebuild.
An append notice stays visible without blocking the workspace. Truncate,
replace, and delete keep the existing page visible but block new disk reads
until Rebuild. Growth without a stable baseline also blocks fresh hydration:
matching samples at the old boundaries do not prove the intervening bytes
are unchanged. With Follow off, an `unknown` watcher result keeps the current
snapshot mounted without publishing invalidation or adopting a new generation.
A transient read failure can surface as `SOURCE_UPDATING`; the reader can retry
within its existing budget or offer explicit Rebuild. Already-hydrated detail
may remain visible as a read-only cached view, labelled with its original
generation. A destructive classification cannot be downgraded by a later
append hint for the same generation.

Before the initial snapshot has indexed or hydrated any records, a failed
first page may trigger a staged same-file rebaseline. The candidate must not
shrink, must pass stability checks, and is adopted only while its original
generation and reader authorization are current. Adoption consumes this
initial-epoch exception and publishes `OPENED`; the reader requests its page
against the new generation rather than accepting a cross-generation reply.
Replacement, deletion, truncation, and later mismatches do not use this
exception. The reader banner offers the existing explicit Rebuild action.

Source Follow and table viewport following are independent. With Follow enabled,
safe new snapshots continue to be adopted while the user reads history. The
Webview keeps one bounded reading page and restores its physical record anchor
and row offset across safe generation changes and layout changes. User scrolling,
selection, search, and page navigation enter Reading; they never suspend source
updates. An in-flight explicit page keeps its complete cursor through generation
adoption, unsolicited profile projection, and bounded empty-page recovery.
A fixed New activity control remains until the current generation's
newest physical row is actually visible. Back to bottom requests the bounded
latest page and resumes viewport following; it clears search and filters while
keeping physical row order. Request completion alone does not clear activity.
User scrolling to the fully visible current source tail also resumes viewport
following without replacing the page, clearing query input, or selecting a
different record. The end of a historical or filtered page does not establish
that the source tail is visible. Layout restoration and active text selection
or editable input do not resume following.
Existing grid navigation and Escape-to-close keep their keyboard meanings.

This supersedes the earlier detail-tail navigation decision. Detail always
retains the explicitly selected physical record, including outside the current
table page. A safe append rebinds that intent through the complete physical
record identity without changing the clicked record. Truncate, replace, and
delete never inherit that intent. Closing the drawer clears its open intent,
so a cancelled or late detail response cannot reopen it. Presentation keys can
survive a verified generation rebind; transport authorization still requires the
complete generation-bound reference.

## Evidence

`src/engine/jsonl-engine.ts`, `src/extension/` controllers, follow policy tests,
Webview detail-recovery tests, and the harness operations report. The full-range proof is deliberately
conservative: a positional file handle is not an immutable filesystem
snapshot, so a moving writer is never silently treated as append-only. The
large-file stable-resync path is explicitly a replacement snapshot, not an
append claim; metadata races that cannot be reconciled remain `unknown`.
Host mutation smoke uses a unique synthetic fixture created exclusively by
that run and retains the original creation handle for append, truncate, and
same-size rewrite. It never reopens a caller-provided path for writing. A
replaced fixture path fails host identity checks rather than writing to the
replacement inode; link count alone is not treated as a race-free guard.

## Boundary

Generation identity does not make the underlying file immutable. For sources
over the 8 MiB inline-baseline threshold, growth can arrive before the original
full-range digest is established. Matching the prefix and old tail does not
prove the intervening bytes are unchanged: without the original fingerprint,
the read guard rejects fresh reads even before the Host publishes a lifecycle
result. A read that passes the guard still uses the original snapshot range;
bytes beyond it are not adopted by that generation. Follow uses bounded resync
rather than treating growth without proof as a verified append.

On Windows, the editor uses the ordinary progressive index. It does not
attach the local exact-snapshot SQLite cache because that cache has not
qualified Windows storage ownership. This fallback leaves any existing cache
files untouched.

An active writer can leave a syntactically incomplete final line. The viewer
reports the observed snapshot and does not join arbitrary physical lines.
When the baseline proof overlaps that writer, Follow pauses at `unknown` and
retains the last rendered generation until a bounded stable resync (or an
explicit Rebuild) is available; the coordinator is bounded by a retry/time
budget. It does not claim continuous append tracking during an unbounded write
burst or silently reinterpret a same-size rewrite as append.

## Revisit Trigger

Revisit when a new storage backend, multi-panel coordinator, or durable index
changes the owner of generations or pending work.

## Rollback

Turn Follow off and rebuild explicitly. The visible page and already hydrated
details can remain as a read-only fallback until the lifecycle owner disposes of
the previous generation. Fresh page or detail reads still require a valid
generation and snapshot.
