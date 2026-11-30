---
id: "showcase"
path: "docs/showcase.md"
title: "JsonlView Showcase"
kind: "guide"
status: "active"
owner: "product"
tags: ["showcase", "workflows", "agent-sessions", "operational-data", "datasets", "evidence"]
evidence: []
revisit: "when reviewed real-data captures or the demonstrated product revision change"
rollback: "remove the showcase links and document, then regenerate docs/index.json"
---
# JsonlView Showcase

Start with a question about a run or a log, narrow the records, then inspect
the source behind the answer. These scenarios show how JsonlView's shared
workbench applies to coding-agent events and operational JSONL.

The walkthroughs were first reviewed against the local combined V3.3/V3.4 source
at `6e06031fda9c04b39df83310414047ab3c0f1ca8`. The Dataset walkthrough describes
source prepared for 0.2.12; the earlier review does not qualify that candidate.
Relative links to source and coverage files follow this document's revision.
Combined runtime qualification,
current-host captures and publication remain pending. The gallery contains
existing fixture-based illustrations. The steel-energy specimen has been
reviewed offline. Reviewed local agent captures for public use are still
pending. This page makes no benchmark or installed-host acceptance claim.

## Scenario cards

### Codex: inspect the tool event behind an outcome

**Start:** a local Codex rollout or exec JSONL file you are authorized to read.

**Walkthrough:** open the file, confirm the suggested profile, and browse
Table or Timeline. Select a tool call or result, inspect its arguments and
response, then use Raw and Bytes to locate the physical record. Where the
current page contains supported relationship evidence, Lineage helps inspect
the connection without treating an unobserved event as missing from the file.

**What to look for:** a derived event label that can be checked against its
source fields, with the original envelope still available.

**Public evidence:** pending a reviewed local capture with producer version,
source digest, selected ordinals, product revision, and reproducible actions.
The [Codex illustration](#illustrative-gallery) is not that capture.

### Claude Code: read the result without losing the patch

**Start:** an authorized Claude Code JSONL transcript containing a tool result.

**Walkthrough:** locate the result in Timeline and open the Inspector. Read
recognized diff or patch content in its provider-aware presentation; use Tree
to inspect surrounding fields and Raw to verify the original payload. Unknown
content remains available for generic inspection.

**What to look for:** the result and its source context in one inspection flow.
A displayed patch is evidence of recorded content, not proof that a command
succeeded or a change was applied.

**Public evidence:** pending a reviewed local transcript and an exact
record-to-screenshot mapping. The existing diff illustration is fixture-based.

### Pi: inspect nested messages and prompt sections

**Start:** an authorized Pi coding-agent session stored as JSONL.

**Walkthrough:** confirm the Pi profile and select a message or tool result.
Inspect recognized content blocks and nested prompt sections, then compare
the presentation with Tree and Raw. Use Lineage only where the displayed page
contains supported parent or tool references.

**What to look for:** readable message content with the nested record shape
still available, including fields the profile does not recognize.

**Public evidence:** pending a reviewed local session, producer version,
and exact selected records. The prompt illustration does not establish this
workflow on a real local session.

### Kimi Code: inspect recorded events without replaying the session

**Start:** an authorized JSONL file matching a supported Kimi Code wire or
persisted server-journal shape.

**Walkthrough:** confirm the Kimi Code profile, inspect recognized messages,
tool events, usage, or context-control records, then check their original
envelopes in Raw. Generic inspection remains available for unknown records.

**What to look for:** a semantic view of the recorded stream. Selecting a
record does not replay a tool, restore a conversation, or execute its content.

**Public evidence:** pending a reviewed local trace identifying the producer
and wire/journal version. No Kimi screenshot is included in this repository's
current gallery.

### Operations: inspect an event file before drawing conclusions

**Start:** a JSONL/NDJSON operational log or a documented export from a real
dataset whose use has been reviewed.

**Walkthrough:** open Table, inspect representative records, and check Schema
and Problems. Apply typed filters or text search to narrow the question. Open
Insights when you need bounded aggregate counts or time buckets, and read its
scope and truncation status alongside the result. Profiles add semantics only
when the record shape supplies enough evidence.

**What to look for:** a finding that can be traced to physical records and the
actual inspected scope. Generic JSONL browsing does not imply a domain adapter,
complete-file analysis, or support for the dataset's original container format.

**Real-data evidence:** the [steel-energy use case](showcase-steel-energy.md)
includes a reviewed 672-record numeric JSONL specimen, attribution and exact
source/export hashes. In **Table**, select the **Dataset** profile, or use
**Dataset Table** from **Generic JSONL** to switch to it. Header microcharts
remain visible while **Dataset Overview** is collapsed; expand it for larger
distribution cards. These observations describe the accepted page, not the
whole file. Use Insights for whole-file questions and check its reported
coverage before treating any result as complete. Combined runtime qualification
and a current-host capture are pending.

### Page overview: move from the chart to the record

**Start:** an accepted query page in Table.

**Walkthrough:** expand **Page overview**. Use **Sequence**, or choose
**Recorded time** or **Compress gaps** when the recorded timing supports it.
Select a chart record to inspect the same physical record in the table and Inspector. Check
the timing coverage and unlocated records before interpreting a gap or bar.

**What to look for:** orientation within the current filtered and sorted page,
without another source scan. The overview starts collapsed and covers at most
500 accepted rows. A call/result gap can include queueing, transport, and
recording overhead. It does not establish execution time, causality, or
coverage outside this page.

**Visual evidence:** a reviewed real-trace capture of the current Page overview is
pending. The older Timeline image below does not demonstrate Page overview.

## Feature-to-proof map

These links identify implementation and test coverage at this document's
revision, plus the separately reviewed steel specimen. The earlier combined
review stays tied to its stated revision. A test file's presence does not assert
a fresh passing run, external producer compatibility, or installed-host behavior.

| Feature | Implementation or contract | Coverage to inspect | Evidence limit |
| --- | --- | --- | --- |
| Codex event semantics | [Rollout profile](../src/profiles/codex-profile.ts), [exec profile](../src/profiles/codex-exec-profile.ts) | [Profile projections](../test/profiles/projection.test.ts), [Codex presentation](../test/webview/codex-event-builder.test.ts) | Real local trace and producer-version capture pending. |
| Claude Code result and patch presentation | [Claude profile](../src/profiles/claude-profile.ts), [tool projection](../src/webview/providers/claude-tool-projection.ts) | [Tool projection cases](../test/webview/claude-tool-projection.test.ts), [event presentation](../test/webview/claude-event-builder.test.ts) | Existing image is illustrative; application of a patch is not verified. |
| Pi nested message presentation | [Pi profile](../src/profiles/pi-profile.ts), [event presentation](../src/webview/providers/pi-event-builder.ts) | [Profile projections](../test/profiles/projection.test.ts), [Pi presentation cases](../test/webview/pi-event-builder.test.ts) | Real session and prompt-capture provenance pending. |
| Kimi Code wire and journal projection | [Kimi profile](../src/profiles/kimi-profile.ts), [journal decoding](../src/profiles/kimi-server-record.ts) | [Profile cases](../test/profiles/kimi-profile.test.ts), [journal cases](../test/profiles/kimi-server-record.test.ts), [presentation cases](../test/webview/kimi-event-builder.test.ts) | Source-backed adapter coverage; no real local capture included. |
| Structured operational events | [Application-log profile](../src/profiles/structured-application-log-profile.ts), [OpenTelemetry profile](../src/profiles/opentelemetry-profile.ts), [format boundary](format-and-profile-boundaries.md) | [Domain profiles](../test/profiles/domain-profiles.test.ts), [OTel Insights](../test/webview/otel-insights.test.tsx) | Source-backed log profile coverage; current-host capture pending. |
| Dataset Table (explicit Dataset profile) | [Dataset profile](../src/profiles/dataset-profile.ts), [accepted-page and disclosure logic](../src/webview/features/record-query/use-dataset-table.ts), [bounded column analysis](../src/webview/dataset-column-analysis.ts), [expanded cards](../src/webview/widgets/insights-panel/dataset-distribution-cards.tsx) | [Dataset wiring](../test/webview/app-column-projection.test.tsx), [column observations](../test/webview/dataset-column-analysis.test.ts) | Candidate source only; at most 256 examined rows and 32 source columns per accepted page, with at most four distribution cards in the expanded overview. Combined runtime and current-host capture pending. |
| Steel-energy numeric specimen | [Dataset Table use case](showcase-steel-energy.md), [public source manifest](assets/datasets/steel-energy/source.json) | Offline source, type and exact Decimal checks on the identified 672-record specimen. | Sample review accepted; combined runtime qualification and current-host capture pending. |
| Current-page waterfall | [Page overview](../src/webview/features/record-query/PageWaterfall.tsx), [bounded model](../src/webview/features/record-query/waterfall-model.ts) | [Model cases](../test/webview/waterfall-model.test.ts), [accepted-page ownership](../test/webview/waterfall-accepted-page.test.ts), [table interaction](../test/webview/waterfall-table.test.tsx) | At most 500 accepted rows; recorded timing and unknowns retain their limits. |
| Source-preserving relationships | [Lineage contract](decisions/075-detail-drawer-page-local-lineage.md), [explicit bounded lookup](decisions/078-lineage-rail-and-explicit-bounded-lookup.md) | [Lineage model](../test/webview/record-lineage-model.test.ts) | Page-local evidence and explicit bounded lookup do not prove a complete session graph. |

## Illustrative gallery

These are existing repository assets that predate the combined source
candidate. They illustrate fixture-based views and are not current-host captures,
verified real local sessions, or industrial dataset results. Exact source
digests and capture receipts for these images are not supplied by this guide.

### Codex timeline and Tree detail

![Illustrative Codex event timeline with tool calls and Tree detail](assets/codex-timeline-exec.png)

Use this to understand the event/detail arrangement; it does not show the
current Page overview.

### Claude Code diff detail

![Illustrative Claude Code tool result with a unified diff and patch](assets/claude-diff.png)

The image demonstrates a presentation shape, not a patch applied to a project.

### Pi prompt detail

![Illustrative Pi prompt sections rendered as Markdown](assets/pi-system-prompt.png)

The image illustrates nested content presentation; a real local prompt capture
remains pending review.

### Event Insights

![Illustrative event Insights with category counts and time distribution](assets/rollout-event-insights.png)

The displayed counts belong to the illustration. They do not measure another
file or establish complete-file coverage.

## Steel energy consumption: reviewed real-data specimen

The [steel-energy guide](showcase-steel-energy.md) uses UCI Steel Industry
Energy Consumption: 672 consecutive source records, seven numeric fields,
weekday/load labels and preserved source timestamps. The exact JSONL sample
has passed offline source/value/type review and is included with attribution
and compact provenance.

In the local source candidate, Dataset Table uses the explicit Dataset profile;
Generic JSONL offers a shortcut to select it. Combined runtime qualification,
a current-host screenshot and publication are pending. Read the guide's scope
and timestamp notes before following its walkthrough.

## Real-data readiness

| Scenario | Present evidence | Still needed for public use |
| --- | --- | --- |
| Codex | Profile and presentation source/tests; illustrative image. | Authorized local source, producer version, digest, exact records, current capture and review. |
| Claude Code | Profile and presentation source/tests; illustrative diff image. | Authorized local transcript, producer version, digest, exact result/patch records, current capture and review. |
| Pi | Profile and presentation source/tests; illustrative prompt image. | Authorized local session, producer version, digest, exact message records, current capture and review. |
| Kimi Code | Wire/journal profile and presentation source/tests. | Authorized local trace, exact producer/schema version, digest, records, current capture and review. |
| Steel-energy dataset | Reviewed 672-record typed JSONL, CC BY 4.0 attribution, official source hashes, exact Decimal/type/order checks; local candidate wiring. | Combined runtime qualification, current-host workflow capture, capture review and publication. |

Keep private transcript bodies and machine paths out of public copy. Link a
real-data capture only after its intended public use is reviewed, with a
sanitized receipt identifier, product revision, and reproducible actions.
Until then, the walkthroughs describe capabilities and the gallery remains
illustrative.

[Back to the product README](../README.md) ·
[Format and profile reference](format-and-profile-boundaries.md)
