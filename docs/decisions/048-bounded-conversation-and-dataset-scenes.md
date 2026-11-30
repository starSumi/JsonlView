---
id: "048-bounded-conversation-and-dataset-scenes"
path: "docs/decisions/048-bounded-conversation-and-dataset-scenes.md"
title: "Bounded Conversation And Dataset Scenes"
kind: "decision"
status: "accepted"
owner: "product"
tags: ["bounded-scan","conversation","datasets","projection"]
evidence: []
revisit: "when projection budgets or dataset observation semantics change"
rollback: "disable the optional projections and retain the physical record table"
---
# ADR-048: Bounded Conversation and Dataset Scenes

Status: accepted

## Pressure

Physical record tables support audit and query but make conversations difficult
to read. Dataset examples require targets, preference alternatives, role and
loss metadata rather than an agent event clock. Both need bounded projections
without introducing a second source of truth or fetching every row detail.

## Invariant

The physical RecordRef remains the identity in every display mode. Query,
ordering, pagination, selection, follow and reading anchors have one owner.
Changing presentation must not issue a different query or reinterpret ordinal
as timestamp. Unknown and invalid records remain inspectable.

## Owner

Profiles own deterministic semantic extraction. Shared contracts own bounded
projection DTOs. The engine derives them during existing record hydration.
The Webview owns rendering and accessible interaction; it never reads source
files or follows external media and tool-output paths.

## Alternatives

- Fetch full RecordDetail for every conversation row: rejected because this
  multiplies requests and defeats the page and detail budgets.
- Reuse only the short table summary: insufficient for reading message text.
- Treat every JSON object as an agent: rejected because dataset targets and
  token sequences have different semantics.
- Compute dataset statistics from truncated preview text: rejected because
  preview truncation would silently change the result.

## Probe

Test each registered profile, malformed and unfamiliar shapes, oversized text,
part limits, omitted content, sparse dataset fields and mixed records. Verify
page order and anchors after append, navigation and display-mode changes.
Use bounded adversarial arrays and category cardinality tests. Verify that
missing tokenizers and unspecified loss masks remain unknown. Static and
unit checks do not establish real-host visual or scrolling acceptance.

## Decision

Conversation is an alternate presentation of the Table workspace, sharing its
existing request and lifecycle path. A bounded message projection carries
actual text and source paths, with explicit truncation. The selected row still
opens the existing semantic, Tree, Raw, Derived and Bytes detail workflow.
Tool, reasoning and bookkeeping rows may use compact strips; they remain
physical records rather than invented conversation turns.
Conversation projections carry at most eight parts and 2,048 UTF-16 code units
of text in total. Hidden or encrypted blocks remain opaque. The receiver
validates fixed projection keys, role and label lengths, twelve path tokens
and eighty code units per path key; malformed optional projections cannot
enter presentation state. These limits are not a whole-message byte budget.

Dataset summaries contain fixed observations and bounded category values,
not copies of prompts or responses. Analysis distinguishes observed token
array lengths from declared counts. Role and loss-weight counts describe only
inspected messages. Missing labels, targets, masks and media are reported with
their evidence and inspection limits; they are never inferred from filenames
or a model-specific training convention. Each aggregate declares its scope,
sample size and partial coverage. A visible-page aggregate cannot claim
whole-file completeness and does not inherit an unrelated aggregate toolbar
scope. JSONL framing and generic fallback remain unchanged.
Dataset summaries are optional on Generic and Dataset row pages and are
validated at the transport boundary. The visible-page panel inspects at most 256 loaded rows,
stays hidden while a replacement page is pending and remains separate from
the independently requested file or filtered-view aggregate. Missing summaries
reduce coverage; they do not count as observations of an empty dataset.

The projection plan is orthogonal to physical query identity. New Webview row
requests state whether the current presentation needs conversation and dataset
scenes, and the engine echoes the page's available capabilities. Table pages
omit both scenes, Conversation pages request only conversation scenes, and
visible Generic Insights table pages may request dataset scenes for the
sample panel; the separate full or filtered Insights aggregation requests no
display scenes and consumes only profile-projected fields. A display switch
reissues the current bounded viewport through the existing query controller,
preserving its anchor, predicate, filters, row types, sort and pagination state.
It does not create a second query owner. Engine callers that omit the plan retain
the historical projection defaults; pages from that contract without capability
metadata are interpreted using those defaults.

If a projection refresh fails, the physical page and selected record remain
usable, missing dataset scenes stay hidden rather than appearing as zero
observations, and the same failed intent is not retried in a render loop. A
new view intent can retry through the existing correlated request lifecycle.
The metadata is additive and does not require a protocol version change.

### Explicit Dataset profile

The additive `dataset@1` profile is displayed as Dataset in the existing
registered-profile selector. It is an explicit domain choice for ordinary
tabular JSONL as well as recognized dataset shapes. Detection returns score
zero without required evidence or filename hints; changing detection thresholds
cannot select it automatically. Existing zero-score profile suggestions keep
manual selection available when automatic detection is disabled. Agent and
log detection retain their existing evidence thresholds and rankings.

The compatibility `AgentRowProjection` envelope carries only `other`, a bounded
summary evidenced at the physical record root and no inferred actor, tool,
session or model identity. Default columns come from the existing record-field
inference and hydration path, without prepended Agent columns. Physical refs,
parse outcomes, raw values and unknown rows remain authoritative. Unrecognized
shapes keep unknown scene/target semantics rather than invented training labels;
record-column coverage does not require a recognized prompt or target.

Legacy callers get the existing dataset scenes for both Generic and Dataset.
Explicit conversation/dataset request booleans remain authoritative; this adds
no wire field, parser, query owner, detection catalog or persistence service.
Reusing Generic's inferred Agent signals or requiring a recognized training
shape was rejected because neither expresses this explicit neutral domain.
Direct regressions cover registration and version guards, detection-disabled
selection, record columns and raw/physical identity, malformed and oversized
rows, explicit projection plans, profile transitions and cancellation. These
source regressions do not establish selector, overview or real-host acceptance.

The Webview consumer separately owns the effective Dataset lens, overview
disclosure and Agent-waterfall exclusion under the same accepted-page guards.
Registering this domain leaf alone does not establish that consumer behavior.
Revisit automatic Dataset suggestions only with reviewed evidence and bounded
detection tests. Rollback is removal of this additive profile and compatibility
branch while retaining Generic inspection and the original source bytes.

The compact workspace uses a primary row for tabs, status and profile controls
and a second row for query and projection controls. Temporary provenance and
Save As remain accessible at narrow widths. Host theme tokens own color and
focus; density changes must not remove keyboard or screen-reader access.

## Evidence

### Dataset Table extension

This consumer revision supersedes the earlier Generic-only local opt-in.
The explicit Dataset Profile activates one Dataset Table presentation before
any semantic scene data has arrived; Generic's retained action selects that
same Profile. Neutral Generic keeps its ordinary table without Agent lanes.
Dataset requests both dataset and conversation scenes through RowQueryController,
including viewport refresh and profile reconciliation.
An accepted OPENED derives its first follow-up projection from that message's
Profile, even before React replaces the preceding reader's retained summary.
The same physical rows, selection and viewport survive Table/Conversation switches.

First use is collapsed. Explicit disclosure uses the existing shared Host
preference across accepted pages; restoring or toggling it does not request rows.
Derived observations and callbacks belong to the accepted document,
generation/epoch, profile id/version/epoch, accepted-rows revision and stable
source-column set. Pending, stale, failed or uncovered pages hide observations
and retire captured actions. Scalar column analysis and semantic summaries
report their separate bounded coverage; unavailable container shapes stay unknown.
App's existing row-request start and accepted source/profile transition boundaries
retire page actions synchronously. Starting and cancelling a replacement between
renders cannot revive the preceding Dataset or Agent callbacks; a fresh rendered
binding acquires the current owner without changing the accepted row identity.
The failed-refresh intent also covers an accepted-profile mismatch when retained
rows already provide the requested scene capabilities. Render reconciliation
does not repeat that failed request; an explicit retry can acquire current ROWS
while the retained physical page and selection remain readable.
Only exact observed primitive categories whose stable ID/path is still filterable
can add an existing RowFilter. Equality retains JSON value type and string case.
Approximate frequencies and source-label-only categories cannot apply a filter.
Issue actions open the existing Insights workspace without changing the query.

The overview precedes the existing grid scroll owner in normal flow. The Dataset
header disclosure correction supersedes the earlier collapse-removes-analysis
rule: column-header microcharts remain available with the overview collapsed.
Expanded distribution cards reuse the same bounded accepted-page column analysis.
Histograms use actual numeric or complete scalar text-length
observations, with text lengths labelled as UTF-16 code units rather than tokens.
Partial, missing and unavailable observations remain distinct; unknown semantic
scenes do not suppress ordinary column coverage. Collapse removes semantic
summary, large-card and overview-detail work while retaining header observations.
Disclosure changes do not reanalyze the accepted page or request rows. Hidden,
pending and retired pages still drop observations and retire captured actions.
Typed category actions in either disclosure state retain the current-owner filter
checks and do not sort or resize their containing header.

The bounded overview body may scroll its own observations; record scrolling
and the single virtualizer remain in RecordTable. Its measured header height is
shared by sticky layout, virtualization, row translation, viewport anchoring and
physical reveal, including return to plain Table/Conversation headers. Resize,
first/last visible row, reveal and reading-anchor checks cover both states.
Dataset mode gates the Agent waterfall builder itself. Only the explicit
disclosure preference is saved; analysis, distributions and callbacks remain local.
Real VS Code reveal timing, theme and narrow-layout acceptance remain host checks.

The existing bounded row/detail contracts, ADR-017, ADR-018, ADR-045 and
ADR-046 provide the lifecycle and query boundaries. Dataset shape conventions
are checked against the official
[LLaMA-Factory data guide](https://github.com/hiyouga/LLaMA-Factory/blob/main/data/README.md).
Implementation tests and host evidence are revision-specific and do not
transfer to a changed candidate.

## Boundary

This decision does not add a tokenizer, training runtime, dataset export,
automatic external-path traversal, complete-file statistics or a new query
language. Kimi storage recognition is a source-pinned profile adaptation, not
permission to execute a provider or replay destructive context operations.
No external validation workspace is a runtime or build dependency.

## Revisit Trigger

Revisit when measured page payloads exceed the transport budget, reading
anchors cannot be preserved, a provider changes storage format, or dataset
workloads justify an explicit independently budgeted aggregation operation.

## Rollback

Remove the request capability and page metadata together, restore legacy
projection defaults for all row requests, and retain the physical table,
generic fallback, row identity and full selected-record detail. The
metadata-only inspection path can remain independently if its own measurements
and tests continue to justify it. Discard disposable analysis projections;
source files are never modified.
