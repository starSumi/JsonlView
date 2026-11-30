---
id: "094-bounded-query-and-operations-workbenches"
path: "docs/decisions/094-bounded-query-and-operations-workbenches.md"
title: "Bounded Query and Operations Workbenches"
kind: "decision"
status: "accepted"
owner: "product"
tags: ["query", "operations", "webview", "host-lifecycle", "authorization"]
evidence: ["source:src/webview/features/record-query", "source:src/webview/features/operations-console", "source:src/extension/operations-configuration.ts", "test:test/webview/query-workbench-integration.test.ts", "test:test/webview/operations-configuration-lifecycle.test.ts", "test:test/extension/document-controller.test.ts"]
revisit: "when adding query syntax, a configuration key, an executable Operations action or a different reader lifetime"
rollback: "revert workbench, bridge and composition together; retain literal search, MCP Operations, source files and settings"
---
# ADR-094: Bounded Query and Operations Workbenches

## Pressure and invariant

Query templates, history selection and Operations pages must not quietly run
queries, inspect another editor or expose a previous reader's settings. The
row controller, request registry, protocol identity and Studio attachment keep
their ownership under ADR-019, ADR-045, ADR-091 and ADR-093. This is a C2 shared
lifecycle and contract change; it introduces no execution engine or storage.

## Owners and decision

The record-query feature owns four fixed Query DSL templates, local drafts,
literal validation and bounded session history. Required slots are nonempty
and at most 512 characters. JSON string escaping and the existing parser
produce the current Predicate. Ordinary search stays literal; SQL remains
unavailable. No new row-query wire contract is introduced.

App binds drafts to the current startup or attachment ID, document, generation
and epoch. Visibility, reopening and placement retain a live owner's draft
without execution. Source invalidation or replacement retires it synchronously.
Run checks active/readable ownership and pending rows, then asks the existing
controller to validate and stage query, mode and filters. Rejected staging
changes no paging, accepted view, history or request. Success records history
and invokes the existing bounded row path once. Retry and rebuild retain the
issued mode; persisted template mode is not reinterpreted as literal search.

The operations-console feature owns Overview, Metrics / OTel, Logs,
Performance, Inspect / Replay and Configuration. The left rail exposes
Operations and a Configuration shortcut. Opening, resuming or switching a
section performs no inspection. Sections show available reader facts and
unavailable adapters; they do not simulate replay, collector health,
ClickHouse connectivity or successful work.

Explicit Configuration reads use GET_OPERATIONS_CONFIGURATION and
OPERATIONS_CONFIGURATION through the existing envelope and request registry.
Replies require exact request, document, generation and epoch correlation.
Native and Studio adapters inspect the actual current document URI. Eleven
allowlisted keys and bounded scalar values cross the bridge; sensitive values
become configured-hidden and failures use fixed messages. Cancel targets one
owned ID. Timeout, hiding and replacement retire results. Retained settings
are masked during the render before lifecycle effects apply a changed context.
No-reader views omit reader actions even when a callback was supplied. Resume
requires a fresh explicit read.

App and the stable shell use the feature facades and existing presentation
hooks. Tool routes pause reader data and READY, admit only selected guarded
tool requests and client-owned cancellation, and retain Sessions tree DOM,
selection and scroll ownership. This adds no settings writer, grant, process
scanner or background editor fallback. Host and Webview bridge changes ship
together; there is no mixed-bundle compatibility promise.

## Alternatives, probe and evidence boundary

Replaying a historical shell would replace newer reader-lifecycle work. The
chosen change composes the two features into the current shell. Implicit Run
on selection was rejected because it hides which reader and filters execute.
Arbitrary settings serialization was rejected in favor of a closed projection
through the existing bridge.

Focused checks must cover stale-owner Run, invalid templates, no-request
selection and hiding, issued-mode recovery, exact cancellation, stale replies,
safe failures, no-reader actions and shell continuity. Static rendering and
controller checks do not prove mounted retention, native geometry or Host
behavior. Integrated qualification, exact artifact review and Host readback
remain separate requirements; this decision claims none of those outcomes.

Rollback reverts the workbench composition, bridge and query-mode changes
together. Literal search and MCP Operations retain their earlier routes;
source files, registrations, settings and stored sessions are not migrated.
