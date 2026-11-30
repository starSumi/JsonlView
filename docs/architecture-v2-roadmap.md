---
id: "architecture-v2-roadmap"
path: "docs/architecture-v2-roadmap.md"
title: "JsonlView V2 Architecture Roadmap"
kind: "roadmap"
status: "accepted"
owner: "product"
tags: ["architecture","control-plane","mcp","native","projection","staged-mutation"]
evidence: []
revisit: "when a V2 capability passes its stage gate or a plane boundary changes"
rollback: "disable the capability and retain the portable read-only path"
---
# JsonlView V2 Architecture Roadmap

Status: accepted planning boundary

This document translates the architecture notes reviewed by the team into
product-owned rules. The notes are design inputs, not runtime dependencies.
The source JSONL bytes remain authoritative, the shipped viewer remains
read-only by default, and every experimental capability must earn promotion
through a contract, failure, resource, and rollback gate.

## Four planes

| Plane | Product owner | Current contract | V2 direction |
| --- | --- | --- | --- |
| Physical fact | `src/engine/`, `native/jsonl-core/` | bounded byte reads, newline offsets, portable fallback | two-level sparse indexes only after measured end-to-end wins |
| Control | `src/extension/`, `src/application/`, navigator | generations, cancellation, typed RPC, source permissions | CQRS-shaped command/query ports; no second store or replay log |
| Projection | `src/profiles/`, `src/webview/` | one physical row to bounded semantic projection | common content blocks and virtualized views with stable physical anchors |
| Agentic boundary | `src/experimental/`, future MCP facade | opt-in read-only navigation and staged mutation contracts | read-only MCP first, then preview-only staging, then independent security review |

The planes are orthogonal. A profile may describe a row but cannot read files;
the Webview may render a projection but cannot mutate a source; an MCP caller
may request a bounded snapshot but cannot bypass the host coordinator.

The optional page overview is a bounded Webview projection of the accepted
query page (at most 500 rows), rather than a source-wide timeline or cache.
`usePageWaterfall` keys it by reader, snapshot, profile and the revision of the
accepted ROWS response. Retained recovery rows and pending/hidden/reveal owners
cannot acquire chart interactions. Sequence retains displayed order; actual
time uses source measurements; duration mode compresses gaps while preserving
overlap. A recorded point or unanchored duration does not establish an interval.
Call/result grouping follows the existing source-specific lineage evidence and
retains both complete physical references; unknown rows remain in the Table.

RecordTable owns actual viewport geometry, rAF-coalesced visible references and
all physical scrolling. A chart range changes visual focus without filtering
or reading data; explicit record activation reuses the existing Inspector
selection/detail path. The same action cannot also trigger selection scrolling.
The extension's single `WaterfallPreferenceOwner` serializes explicit expand/
collapse writes to `jsonlView.pageWaterfall.v1`, shared by native and Studio.
First use is collapsed and does no chart model/layout/SVG work; valid saved
choices win. Bootstrap/broadcast do not write. Failed writes retain the last
saved value for other/new panels and report the initiating panel's unsaved
choice honestly. Page-local range, cursor and scroll intent are never durable.

## Delivery stages

1. **P0 contract freeze**: keep physical offsets, generation identity, bounded
   hydration, and unknown-record visibility stable. Add conformance fixtures for
   generic agent envelopes, malformed tails, tool correlation, and redaction.
2. **P1 sparse read acceleration**: evaluate two-level sparse segments and
   absolute cursors against the portable engine. A native candidate must prove
   offset equivalence, cancellation, memory bounds, and a repeatable
   end-to-end win before selection.
3. **P2 read-only control plane**: finish metadata-only provider adapters and
   bounded navigator queries. Keep provider databases read-only and discovery
   opt-in.
4. **P3 staged mutation experiment**: immutable base plus bounded delta
   intervals, diff preview, authority lock, idempotency, stale-generation
   rejection, and crash reconciliation. No original-file replacement is implied.
5. **P4 read-only MCP**: expose bounded list/get/read/search calls over the same
   snapshot and catalog contracts. Enforce source allowlists, output caps,
   cancellation, redaction, and opaque identifiers.
6. **P5 measured extensions**: consider Roaring-style indexes, PieceTree/LSM
   staging, DuckDB/ONNX sidecars, or source commits only with a separate ADR,
   benchmark corpus, threat review, and rollback receipt.

## Non-goals and hypotheses

Memory mapping, zero-copy IPC, lock-free scheduling, CSS Custom Highlight,
Roaring bitmaps, PieceTree, DuckDB, ONNX, and 120 FPS are hypotheses or
implementation options. They are not current product promises. A benchmark must
measure p50/p95 latency, peak RSS, cancellation latency, frame time, bytes
copied, malformed-input behavior, and recovery before any claim is promoted.

The current JSONL viewer does not become a microservice, BFF, event-sourced
database, or mandatory MCP host. CQRS is used as a responsibility vocabulary:
commands cross an explicit host boundary and queries read immutable snapshots.
It does not justify duplicating state or introducing a second event log.

## Input note register

The reviewed design inputs cover Rust taste and agent constraints, Webview and
TypeScript platform rules, CQRS context synchronization, perceptual SNR,
evaluation-driven development, audit/OTel separation, error degradation,
multimodal and dataset tooling, physical topology, MCP, staged PieceTree/bitmap
projection, and the architect notes on sparse indexes and V2 topology. Their
portable decisions are recorded here and in the linked ADRs; the original Vault
notes remain read-only research material.

## Acceptance and rollback

Every stage needs a clean candidate revision, focused tests, negative and
failure-injection cases, type/build checks, and an external receipt for host or
performance claims. A failed experiment is disabled and the portable read path
remains available. Rollback is a scoped revert or capability gate change; source
bytes and user-owned files are never silently rewritten.
