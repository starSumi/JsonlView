---
id: "088-v3-studio-host-and-material-boundaries"
path: "docs/decisions/088-v3-studio-host-and-material-boundaries.md"
title: "V3 Studio Host and Material Boundaries"
kind: "decision"
status: "proposed"
owner: "product"
tags: ["architecture", "app-shell", "host", "history", "recovery"]
evidence: ["source:src/application/ports/session.ts", "source:src/extension/document-controller.ts", "source:src/webview/protocol-client.ts", "source:src/infrastructure/navigator/collections-store.ts"]
revisit: "before first-slice implementation and before Studio wire, durable writes, store migration or standalone delivery"
rollback: "leave existing runtime in place; preserve all source files, saved copies, grants, journals and recovery data"
---
# ADR-088: V3 Studio Host and Material Boundaries

## Pressure and invariant

A self-contained studio needs a controlled left command surface, truthful Import/history/Save As state and a later independent Web Host. The source stays read-only authority. UI optimism, a successful postMessage, SQLite WAL or browser download cannot establish that bytes and metadata are durably retained. Existing query, cancellation, authorization and Collections journal owners must remain intact.

This is a proposed decision bound to source `0df995e6c3179e39311de8e980ee770dd0492b42`, tree `b815dc60b41b8aafd07ef861995bce244dcbd6fa`. It is not implementation authorization or completed architecture acceptance. The complete field, failure, ownership and scenario contract is [V3 Unified Studio](../designs/v3-unified-studio.md).

## Proposed owner and decision

Use the selected 40px rail and 272px controlled drawer, revising the previous 260px direction. Revised clickable states require review before UI implementation; the older prototype's checks do not cover the new size. Preserve native contributions until left-action parity and installed-host evidence pass.

First isolate two independent slices: A owns pure material DTO/guards and application ports; B owns an injected existing-VS-Code HostRuntime transport/state/bootstrap adapter. Neither changes App, HTML, shared envelope, current messages, storage or dependencies. A later single integrator owns those shared seams. Reuse existing application/session ports, DocumentController hooks and protocol-client correlation/generation/cancellation; do not introduce a parallel query owner or assume a switchSource API exists.

Separate material source-reference/managed-copy, availability, history durability, per-attempt save state and immutable prior copy facts. IDs/revisions resolve the selected material in Host. Save As never implicitly rebinds the source; verified copy success survives subsequent open failure/cancellation. Native verified-path, browser-handle-close and download-initiation receipts state different capabilities. History grouping does not authorize sources or file a user Collection; explicit filing retains current CAS/journal.

Durable operations require intent/payload binding before effects, reservation, owned-byte verification, metadata commit and restart reconciliation. File, SQLite, ACK and editor-open are independent effect boundaries. Unknown ownership/effect stays recoverable; timeout never justifies blind replay. Exact-signal cancellation suppresses stale publication without erasing a committed fact. Original references reauthorize/reobserve and never promise a preserved byte snapshot.

Keep existing Catalog WAL/NORMAL projection and Collections WAL/FULL/schema/journal intact. A first persistent material adapter may use an independent SQLite/blob store. This is a staged three-store deviation from the desired single-store shape, not single-store completion. A later consolidation requires a separate numbered migration, measurable reason, backup/readback, concurrent-writer and crash-recovery contracts and reversible cutover preserving receipts.

Retain the 100-managed-item/2 GiB candidate as an admission ceiling; compatible v1 inline intake remains 1 MiB/10,000 records, while 16 MiB chunked upload is separately versioned/deferred. Finite proposed reference/metadata/queue limits and truthful capacity refusal replace silent LRU deletion. No recovery/old data is deleted to admit new work. These are reviewed implementation proposals, not active settings.

Standalone Web remains explicit opt-in and deferred: separate link/control/source identities, no queued offline mutations, status lookup after uncertain effects, authenticated local file access, bounded encoded replies/receive credit, uploads/downloads and owned shutdown. Serialized wire budgets must be settled before Web implementation; page hydration limits do not supply them. Existing private stdio MCP and win32 package staging do not establish a Web server or installable Studio CLI.

## Alternatives

Replacing App/engine from illustrative code loses existing behavior and is rejected. A send-only adapter misses state/bootstrap/lifecycle and is rejected. A new unguarded message bus duplicates current protocol ownership. Immediate store consolidation or adding material tables to the exact-verified Collections schema introduces migration scope before its failure contract is proven; defer. A separate initial material store costs another small DB but preserves existing lifecycle/rollback and needs no old-store data migration. Reconsider only with measured operational benefit or explicit single-file export need.

## Probe, evidence and boundary

The source supplies current owners and limitations; it does not prove the proposal works. Architecture review evaluates the fourteen entry conditions in the design. A/B independently need exact-candidate L2 positive/negative contract/adapter tests and dependency checks. Persistence requires real file/SQLite crash and lost-ACK faults; UI needs revised real DOM and installed VS Code evidence; Web needs its own connection/auth/upload/shutdown tests. Package/install/reload/human and authorized remote readback remain separate gates. None has passed merely by publishing this record.

## Revisit and rollback

Revisit on scope/identity/budget/host-capability changes, before each deferred effect boundary and if store topology needs consolidation. Preserve current document protocol and existing runtime until integration parity is demonstrated. Roll back composition/unused modules independently; disable new writes while retaining metadata/blobs/recovery. Never delete originals, saved destinations, source permissions or Collections journal, and never downgrade a schema in place.
