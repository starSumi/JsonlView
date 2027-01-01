---
id: "039-architecture-evolution-slices"
path: "docs/decisions/039-architecture-evolution-slices.md"
title: "Architecture Evolution Slices"
kind: "decision"
status: "accepted"
owner: "product"
tags: ["architecture","migration","vertical-slice"]
evidence: []
revisit: "when a migration boundary or consumer changes"
rollback: "revert one vertical slice and retain the facade"
---
# ADR-039: Architecture Evolution Slices

Status: accepted

## Pressure

JsonlView is a runtime-bounded modular monolith with a versioned extension
host/Webview protocol. The next refactor steps must reduce change coupling
without making a package split, a second export surface, or a large rewrite the
new source of risk.

## Direction

The proposed next stage uses three small, reversible practices:

1. **Barrel export isolation.** Keep compatibility barrels thin and explicit.
   A barrel may expose a stable public facade, but it must not become a second
   owner of parsing, lifecycle, or provider semantics. New symbols should be
   exported from the owning module first, with compatibility exports measured
   and retired only after consumers migrate.
2. **Test colocation.** Place focused tests beside a pure policy or bounded
   adapter when that improves discovery and ownership. Cross-runtime contract,
   integration, and installed-host tests remain in their existing suites. The
   move is incremental and does not duplicate a test merely to change its
   location.
3. **Staged vertical migration.** Move one user-visible slice at a time from
   contract to owner to presentation, keeping the existing facade and wire
   shape during migration. Each slice records its owner, characterization
   coverage, before/after measurements, and rollback point.

## Guardrails

- JSONL bytes remain the physical authority; indexes, catalog rows, and UI
  projections remain disposable.
- Extension Host lifecycle, cancellation, generation fencing, and IPC remain
  host-owned. The Webview remains a bounded projection and interaction layer.
- A slice must preserve malformed-input fallback, raw values, budgets, and
  stale-response rejection before the next slice starts.
- A package/workspace split, a new network service, or public release needs a
  separate decision and evidence; this proposal does not authorize any of
  those changes.

## Evidence and links

- [ADR-014: Large module boundary governance](014-large-module-boundary-governance.md)
  defines seam-first extraction and characterization requirements.
- [ADR-035: Runtime-bounded decomposition and toolchain ownership](035-architecture-decomposition-and-toolchain-ownership.md)
  records the current modular-monolith boundary and compatibility-barrel rule.
- [ADR-015: Curated release-note CI guard](015-changelog-ci-guard.md) and the
  focused suites provide the current change and validation gates.

## Recorded progress

The profile policy, record-query, event-presentation, content-analysis, and
provider-specific event-builder slices have now been completed on isolated
candidates. Each keeps the original facade and records focused
characterization coverage before any owner retirement. The event presentation
slice moves the renderer and bounded section model into a feature directory,
while the provider builder remains a pure, provider-owned projection. The
content analysis slice moves bounded JSON, Markdown, and language
classification into a React-free owner.

The current candidate also contains the first transport and application
vertical slices. Shared envelope validation and cancellation now have one
typed transport owner, while bounded record-page loading is expressed as an
application use-case behind a reader port. The existing facades and wire shape
remain in place for rollback; filesystem, provider, native, and domain roots
remain deferred until their own contracts and evidence are ready.

The product imports the query execution DTO and AST through
`src/shared/contracts/query-dto.ts` and `src/shared/contracts/query-ast.ts`.
Both facades re-export the canonical v1 validators from
`packages/mcp-server/src/contracts/`, so the product and standalone runtime
validate the same wire shape. The previous `src/shared/query-dto.ts` path
remains available for compatibility. Serialization, parsing, and rejection
tests characterize the v1 contract. To roll back the consolidation, restore
the former implementations behind the same import paths.

The paired measurement for these slices used the fixed 100,000-record,
47,167,597-byte synthetic corpus with the Node scanner on Windows x64 / Node
v24.15.0. The candidate measured 28.047 ms for the first page, 143.657 ms for
complete indexing, 11.341 ms for a reverse page, 44.4 MiB peak RSS delta, and
812,102 bundle bytes. The comparison measured 28.564 ms, 143.685 ms,
11.369 ms, 43.0 MiB, and 800,640 bytes respectively; the boundary digest was
identical. The measurement is a single paired local observation and is retained
in the harness run evidence, not a general performance promise.

## Revisit trigger

Revisit this proposal when a second runtime consumes a stable engine package,
when test ownership becomes ambiguous after a move, or when a staged slice
changes bundle size, request count, memory, or installed-host behavior beyond
its measured budget.

## Rollback

Revert one vertical slice at a time while retaining its characterization tests
and contract evidence. Keep the original facade until the migrated owner has
passed focused, typecheck, build, and relevant host validation.
