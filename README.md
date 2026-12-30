# JsonlView

**Inspect agent runs and operational JSONL in VS Code.**

Find a failed tool call, read a patch, or check an unfamiliar event without
losing its original record. JsonlView brings Table, Timeline, search, and
structured detail to file-backed JSONL and NDJSON. Inspection is read-only;
the source file stays unchanged.

[Install](#install) · [First workflow](#a-real-use-path) ·
[Quick Start](docs/getting-started/quick-start.md) · [FAQ](docs/troubleshooting/faq.md) ·
[Showcase and evidence](docs/showcase.md) ·
[Supported formats](docs/format-and-profile-boundaries.md)

## Why JsonlView

JSONL is easy to append and hard to read once messages, tool results, and
telemetry share the same file. JsonlView lets you narrow the records first,
then open the detail you need. Semantic profiles add labels and fields while
Raw and Bytes keep the physical source within reach. Unknown events and
malformed rows remain inspectable.

| Start with a question | Use JsonlView to | Keep the evidence in view |
| --- | --- | --- |
| What happened during an agent run? | Browse Codex, Claude Code, Pi, or Kimi Code events with a matching profile. | Inspect the original envelope and the fields behind a derived label. |
| What did the tool return? | Open a result, patch, or nested message in the record Inspector. | Switch between the structured presentation and Raw. |
| Where is the event in this page? | Expand **Page overview** and select a chart record. | Return to the same physical record; missing timing stays explicit. |
| What changed in this operational log? | Filter structured events, check Schema and Problems, then request Insights. | Read the displayed scope and limits before treating counts as complete. |

The [Showcase](docs/showcase.md) walks through these scenarios and maps each
feature to source and test coverage. A reviewed steel-energy JSONL specimen is
included. Local agent captures for public use and a current-host dataset
demonstration are still pending. Existing images are illustrative. These
instructions describe the unreleased 0.2.12 preparation source. The earlier
V3.3/V3.4 review is pinned in the Showcase and does not qualify this candidate.

## See It

### Query Studio

**Query Studio · Query DSL**

![Query Studio showing Query DSL templates and a draft preview](docs/assets/showcase-query-studio.png)

### Diff and prompt detail

Select a recognized Claude Code tool result or Pi message in the Inspector.
Inspect its diff, patch, or nested prompt payload, then compare Tree and Raw
with the original record. Recorded content does not prove a patch was applied.
The [Showcase gallery](docs/showcase.md#illustrative-gallery) keeps the existing
Claude Code and Pi illustrations with their evidence limits.

### Agent profile timelines

**Codex · Timeline and Tree detail (dark theme)**

![Illustrative Codex event timeline with tool calls and Tree detail](docs/assets/codex-timeline-exec.png)

This existing fixture-based screenshot illustrates Timeline and Tree detail.
It is not a verified real local trace or a capture of the v33 interface. See
the [Showcase gallery](docs/showcase.md#illustrative-gallery) for Claude Code,
Pi, and Insights views, with their evidence limits stated beside each image.

### Event analysis

Filter the records before requesting Insights, then read its scope and
truncation status alongside the category counts or time buckets. Those results
describe the inspected scope, not necessarily the whole file. Dataset Table's
column observations cover the accepted page separately. The
[operational walkthrough](docs/showcase.md#operations-inspect-an-event-file-before-drawing-conclusions)
describes that distinction; a current-host demonstration remains pending.

### Local coding agents

**Codex · Session timeline**

![Codex timeline with selected session metadata](docs/assets/showcase-codex-timeline.png)

**Codex · Event Insights**

![Codex timeline next to an Insights summary](docs/assets/showcase-codex-insights.png)

**Claude Code · Causal rail**

![Claude Code event table with the causal rail](docs/assets/showcase-claude-causal-rail.png)

**Claude Code · Tool-result diff**

![Claude Code recorded tool result in the diff viewer](docs/assets/showcase-claude-diff.png)

**Pi · Event table**

![Pi event table with the current-page overview](docs/assets/showcase-pi-event-table.png)

**Kimi Code · Record details**

![Kimi Code table with expanded record details](docs/assets/showcase-kimi-record-details.png)

### Datasets

**Dataset Table · Column charts**

![Dataset Table with column charts and expanded record details](docs/assets/showcase-dataset-table.png)

**Dataset · Overview and conversation**

![Dataset overview and conversation views](docs/assets/showcase-dataset-conversation.png)

### Agent Sessions, imports, and operations

**Agent Sessions · Session actions**

![Agent Sessions navigator with the session context menu open](docs/assets/showcase-agent-sessions.png)

**Import Source · JSONL preview**

![Import Source showing a pasted JSONL draft alongside its preview](docs/assets/showcase-import-source.png)

**Operations · Reader snapshot**

![Operations overview showing the reader snapshot and diagnostics](docs/assets/showcase-operations-overview.png)

### MCP and diagnostic handoff

**MCP Operations · Access controls**

![MCP Operations showing access controls and runtime observation](docs/assets/showcase-mcp-access.png)

**Diagnostic handoff · VS Code Chat**

![JsonlView diagnostic notice next to a VS Code Chat handoff](docs/assets/showcase-diagnostic-handoff.png)

## What You Get

- **Bounded browsing:** byte-aware indexing, virtualized pages, lazy detail
  hydration, and BigInt-safe ordinals for large files.
- **Views for different questions:** Table, Timeline, Schema, Problems,
  Insights, Tree, Raw, Derived, and Bytes.
- **Current-page overview:** an optional waterfall with **Sequence**,
  **Recorded time**, and **Compress gaps** views when the evidence supports them. It uses the
  accepted query page, starts collapsed, and shows timing coverage. A call/result
  gap can include queueing and recording overhead; it is not measured tool CPU
  time or a complete execution trace.
- **Dataset Table (candidate source):** choose the **Dataset** profile, or select
  **Dataset Table** in **Generic JSONL** to switch to it. Column header charts
  stay visible when **Dataset Overview** is collapsed. Analysis covers up to
  256 rows and 32 source columns on the current result page. The expanded
  overview shows cards for up to four columns. Check the coverage before
  comparing counts. Only categories with exact typed values offer filter actions.
- **Page-local record lineage:** inspect supported relationships in the current
  filtered and sorted result page from the selected record. It uses the accepted
  page without another source scan, page request, or IPC; relationships outside
  that page are unobserved and remain explicitly uncovered. The legacy Graph
  Host protocol is dormant in the Webview and retains its existing safeguards.
- **Useful semantics:** automatic profiles for Codex, Claude Code, Pi coding
  agent, Kimi Code, OpenTelemetry, structured application logs, software-engineering
  trajectories, and generic JSONL fallback.
- **Provider-aware details:** tool results, diff and patch payloads, thinking,
  checkpoints, and nested system prompt sections remain inspectable in the
  shared Tree, Raw, Markdown, and JSON detail surfaces.
- **Safe inspection:** malformed records remain visible, unknown events fall
  back to generic JSON, and the exact source stays available for copying.
- **Focused analysis:** typed filters, text search, physical paging, row-order
  control, bounded category/time Insights, and an opt-in tail Follow mode.
- **Agent session navigation:** an optional read-only source/session hierarchy
  in the Studio's own left pane, with parent/child relationships and bounded
  incremental loading for supported local agents.

### Agent Sessions (opt-in)

Open **Agent Sessions** in the Studio's left rail or choose **Open Agent Sessions
Workbench** in the **Agent Sessions** Activity Bar welcome view. You can also
use the editor-title button or run **JsonlView: Open Agent Sessions Workbench**.
These entries reuse the active JsonlView editor. With no active JsonlView
editor, the command opens or reuses one Sessions workbench in the editor area.
Opening the workbench does not authorize a source or start a scan.

Choose a provider with **Add selected provider** or **Connect and browse sessions**
and review the source before choosing **Authorize source**. After confirmation
succeeds, JsonlView enables Sessions if needed and refreshes the source. Provider
choices and pending consent rows do not themselves discover or authorize a source.
Clicking a session opens it in JsonlView.
The same left pane provides source actions, Collections, sorting, paste, and
Recent Previews recovery. File/folder selection and Save As use host file
dialogs. `jsonlView.sessionNavigator.enabled` is off by default; enabling it
and authorizing a source are separate actions.

### Source entry

In Agent Sessions Workbench, open **Import** from the left rail. Choose
**Add files** or **Add folder** to select a local source, then review the scope
and choose **Authorize source** to register it for read-only access. Selecting
a source does not authorize it.

For pasted JSONL, the sidebar's **Preview draft** checks the draft and opens a
temporary preview. The expanded workspace shares the same draft: **Check draft**
validates it without granting access or creating a preview; choose **Open
temporary preview** afterward. A draft accepts up to 1 MiB of UTF-8 and 10,000
records, with one valid JSON value per line. Blank lines are rejected, but a
final newline is allowed. Use **Save As** to keep a separate copy. Recent
Previews can reopen the temporary preview or its saved copy separately during
the current session; restart recovery is not promised.

To save a separate raw copy, open the source in JsonlView and run
**JsonlView: Export Entire Raw JSONL Source…** from the Command Palette or
editor title. It copies every physical byte, including
malformed rows, up to 1 GiB; table filters and sort do not change the export.
Choose a new destination: existing files are never replaced. Cancel before
publication to stop the copy. Destinations must support filesystem hard links;
some removable drives and network shares may reject the operation.

For a smaller scope, run **JsonlView: Export Selected / Range / Matching Raw
Records…** from the Command Palette or editor title. Choose the selected detail record, a 0-based
inclusive physical ordinal range, or all matches of the last successfully
delivered query. Matching exports scan the source rather than exporting only
the visible page; table sort does not change ascending physical output order.
Every included record retains its original bytes and delimiter, including CRLF
and invalid UTF-8. With an active predicate, blank or invalid JSON/UTF-8 records
do not match, consistent with table queries. This is a raw full-record copy,
not a projected-column format.

The scoped operation permits at most 256 MiB of source scanning, one million
examined records, 64 MiB of output and a 30-second cooperative precommit
deadline. Predicate inspection permits records up to 1 MiB. Exhausting a limit
fails before publication; no partial result is presented as complete. Changing
the accepted selection, predicate, source or profile while the save picker or
copy is active revokes that captured intent.

Use **JsonlView: Inspect or Retry Raw Export…** from the Command Palette after
an interrupted result. The retained operation ID and
selection digest stay unchanged. Inspection proves the destination by file
identity and SHA-256; an unknown or unrelated target is preserved. Explicit
retry requires a current open-document grant and the same observed physical
source version and profile, including after reopening VS Code. A previously
committed output that was later moved or deleted is never automatically
recreated. Journals and pending raw spools live in extension-owned local global
storage; pending/corrupt state is retained, with caps of 256 operations and eight
scan attempts per operation. Full storage refuses new operations; it does not
evict recovery evidence. See [ADR-072](docs/decisions/072-scoped-raw-export-recovery.md)
for lifecycle, platform limits and rollback.

## Install

Choose one registry build for the VS Code installation.

| Registry | Extension identity |
| --- | --- |
| [Open VSX](https://open-vsx.org/extension/Sumi-Sophia/jsonl-view) | Sumi-Sophia.jsonl-view |
| [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=Sumi-Sophia.jsonlview-data-studio) | Sumi-Sophia.jsonlview-data-studio |

You can also open the VS Code Extensions view and search for **JsonlView Data
Studio**. The extension declares VS Code `^1.136.0` and requires file-backed
random access. Virtual workspaces are not supported.

If activation reports a conflicting extension, find it by the extension ID in
the notice. Disable or uninstall the build you do not intend to use, then reload
the window. The registry builds share the custom editor ID `jsonlView.editor`
and several commands and settings.

## A Real Use Path

1. Open a .jsonl or .ndjson file in VS Code. Use **Open With** when another
   editor is registered for the file type.
2. Start in **Table** to scan records. Switch to **Timeline**, **Schema**, or
   **Problems** when the shape or data quality needs a different view.
   In Query Studio, edit a **Text** or **Query DSL** draft and select **Run** to
   apply it to the current source. Query DSL uses fixed templates to filter records.
3. Select a record to open the detail drawer. Use **Lineage** for supported
   relationships within the current result page, **Tree** for structure,
   **Raw** for the exact source, **Derived** for bounded semantic fields, and
   **Bytes** for physical offsets.
4. Apply a profile when the automatic suggestion needs confirmation. Profiles
   add labels and fields; they do not rewrite the JSONL record.
   Choose **Dataset** for tabular data, or switch to it with **Dataset Table**
   from **Generic JSONL**. The [steel-energy guide](docs/showcase-steel-energy.md)
   shows how to read the page limits.
5. Enable **Follow** when a producer appends to the file. Use **Insights** only
   when you need bounded aggregate counts or time buckets.
6. Open **Agent Sessions** in the SPA left rail to connect an explicitly chosen
   local provider or add files/folders. Review and confirm source access. For a
   connected provider, JsonlView enables Sessions if needed and refreshes the
   source. Collections and Recent Previews are available from the same pane.

## Opt-In Product Lines

The editor is read-only by default. The following surfaces are deliberately
opt-in or disabled by default:

| Surface | Default | What it does |
| --- | --- | --- |
| Profile auto-detection | On | Suggests a semantic view from bounded samples. |
| Follow | Off | Tracks an append-only tail after an explicit action. |
| Insights | On demand | Runs a bounded aggregate scan only when opened or refreshed. |
| Dataset Table (candidate source) | Explicit Dataset profile | Shows bounded observations for the current result page. |
| Agent Sessions | Off | Reads authorized local agent metadata into the SPA left pane. |
| Native newline scanner | Off | Probes the optional accelerator only when configured. |
| MCP navigation contract | Disabled | Keeps the experimental metadata adapter out of runtime transports. |
| Read-only MCP stdio | Explicit launch | Serves one source granted by the launching client; activation never starts it. |
| ACP diagnostic delivery | Explicit action | Starts a configured local ACP adapter in a trusted workspace. |
| OTLP export | Disabled | Keeps observability export out of the product until separately enabled. |

## Privacy And Source Authority

- JsonlView never edits the source file, executes its contents, or requires a
  network connection to browse it.
- Indexes, session catalog rows, and Webview projections are disposable
  metadata. The source JSONL remains the authority.
- Record hydration is bounded. Raw and Copy preserve the available source
  value when a structured view is incomplete or ambiguous.
- Agent Sessions reads local provider metadata only after opt-in and keeps
  transcript bodies out of its catalog.
- The metadata-only MCP navigation contract and OTLP export remain disabled.
  The opt-in query MCP server uses stdio; the default product path creates no
  network listener.

## External Read-Only MCP

The private workspace CLI additionally supports bounded Codex session discovery
and public-turn reading with an explicit per-process directory grant. Build its
native safety prerequisite and follow `packages/mcp-server/README.md` in a source
checkout. This private package is not included in extension artifacts; use the
[packaged stdio configuration](#packaged-stdio-configuration) for the shipped entry point.
Only the qualified Windows local rollback-journal storage path is supported;
active WAL, missing native capability and unqualified storage return errors.
Stopping the process revokes the grant and invalidates continuation tokens.

With a reader open in Studio, select **MCP Operations** in the left rail. Under
**MCP session access**, choose **Grant MCP access…** and confirm a configured
Codex source and one access level: metadata, metadata with titles, or content.
Open **Explicit catalog inspection** and choose **Inspect granted catalog…** to
see bounded results. **Revoke MCP access** clears the Host's session grants. This
workspace shows Host-owned observations. It does not observe external stdio
processes. Registering a source in Agent Sessions grants no MCP access. The
Command Palette also offers **JsonlView: Grant MCP Session Access…**,
**JsonlView: Inspect Granted MCP Sessions…**, and **JsonlView: Revoke MCP Session
Access**.
See [ADR-091](docs/decisions/091-session-catalog-and-mcp-operations.md) for qualification and rollback.

### Packaged stdio configuration

The extension package includes `dist/mcp-server.cjs`. An external MCP client can
launch it with Node 22.12 or newer (the product pins Node 24.15.0). Resolve
`<extension-root>` to the extracted package or the exact installed extension
directory. No npm binary installation is required. A client configuration is:

```json
{
  "mcpServers": {
    "jsonlview": {
      "command": "<absolute-path-to-node>",
      "args": ["<extension-root>/dist/mcp-server.cjs"],
      "env": {
        "JSONLVIEW_EXTENSION_PATH": "<extension-root>",
        "JSONLVIEW_MCP_SOURCE_ID": "acceptance-source",
        "JSONLVIEW_MCP_SOURCE_PATH": "<absolute-path-to-authorized-source.jsonl>"
      }
    }
  }
}
```

This is the native Claude-style configuration shape; use the client's native
MCP table for Codex. `SOURCE_ID` and `SOURCE_PATH` are required. The extension
root defaults to the parent of the server's `dist` directory. In raw mode, launching grants
this process access to the configured file's canonical path at launch; tool
inputs cannot choose another file. Use an existing regular file. A link that
later resolves to a different path is denied, while direct replacement at the
same canonical path is allowed. This grant is separate from VS Code authorization and
ends when the client stops the process. A configured root is not a directory
listing grant. Use only a file you explicitly intend to expose to that client.

Set `JSONLVIEW_MCP_PROFILE` to `claude-code-session`, `codex-rollout`,
`pi-coding-agent`, or `kimi-code-session` to select Profile mode for the same
single-file configuration. It serves only the bounded user and assistant
visible-text projection via `jsonlview_read_profile` (request schema
`jsonlview.read-profile.request.v1`); raw queries and trajectory resources are
unavailable. An invalid or empty Profile name prevents startup. Profile mode
pins the file identity: replacing the file requires a new process launch.

The server identifies as `JsonlView` version `0.1.0`. It accepts MCP
`2026-07-28`, `2025-11-25` and `2025-06-18`. Legacy clients use `initialize`
followed by `notifications/initialized`; modern requests supply the per-request
protocol-version/client-capabilities metadata and may use `server/discover`.
In raw mode it advertises `tools` and `resources` capabilities:

| Surface | Contract |
| --- | --- |
| `jsonlview_query_records` | Bounded raw physical records; ordinal and byte offsets are decimal strings in the current file, not across-file snapshot cursors. Restart raw pagination from zero if the file rotates or is rewritten. Maximum 256 rows and 512 KiB per query. |
| `jsonlview_query_trajectory_slice` | Bounded semantic matches for `actor` and/or `hasError`, explicit unknown values, partial cursors and fixed errors. Maximum 128 matches; see [ADR-066](docs/decisions/066-bounded-trajectory-query-contract.md). |
| `jsonlview://source/{sourceId}/spine` | Resource template for an initial bounded trajectory spine with omission counts; encode the source ID as one URI segment. |

The portable raw reader caps each request at 64 MiB of scanned source bytes.
A validated in-memory SQLite checkpoint can seek directly to a later page;
without a valid checkpoint, the reader rescans from byte zero and may return
`scan-budget-exceeded`. The scan budget counts bytes read for the page, not its
absolute file offset.

In both modes, call `tools/list` for the server's actual argument schemas and
`resources/read` with `jsonlview://guide/query-syntax` for the bundled offline
guide. Discover the guide with `resources/list`. In raw mode,
`resources/templates/list` exposes the authorized source template.
There is no HTTP service, background daemon, write tool or implicit source
discovery. The packaged physical query uses the cancellable portable reader;
the optional native accelerator is not required.

The default server budget is 3000 ms from admission through queueing and work,
with two active and eight queued requests. `JSONLVIEW_MCP_BUDGET_MS` accepts
1–60000 and `JSONLVIEW_MCP_MAX_CONCURRENCY` accepts 1–8. Semantic query deadlines
are also capped by their own request budget. The transport rejects input lines
over 1 MiB, bounds responses to 4 MiB and bounds tool arguments to 32 KiB. Reads
and cancellation are cooperative; an active filesystem operation cannot be
preempted. Snapshots observe metadata and do not promise immutable file content.

For a small physical query, call `jsonlview_query_records` with
`{"sourceId":"acceptance-source","startOrdinal":"0","limit":2,"maxBytes":4096}`.
Successful configuration or tool listing alone does not prove external-client
interoperability: verify a real bounded tool call against a synthetic file and
record the loaded package revision. [ADR-052](docs/decisions/052-rust-query-mcp-acp-boundary.md)
defines the protocol/process boundary and rollback.

ACP diagnostics use **JsonlView: Send Last Diagnostic via ACP** with
`jsonlView.acp.command` and optional arguments in a trusted workspace. The
configured adapter must support **ACP v1 over local stdio**. The adapter uses
the provider's existing login state and receives the active JSONL
as an explicitly configured read-only MCP server. Tool permission requests offer
once-only choices; closing or cancelling the operation closes its owned ACP
session. UTF-8 transcript chunks retain their characters and session identity.
The notification and status bar show startup, handshake, session creation,
response and permission stages with elapsed time. The status entry opens
JsonlView Output. Failures identify the stage, timeout or safe error code;
adapter stderr and RPC error bodies stay private. A response timeout can happen
after submission, so the extension never automatically resends the diagnostic.
The MCP server stops and cancels pending reads when its client closes the input
stream or response delivery fails. See [ADR-079](docs/decisions/079-acp-mcp-stream-lifecycle.md).

See [format and profile boundaries](docs/format-and-profile-boundaries.md) for
the exact contract and unsupported formats.

## Supported Boundary

The current adapter reads file-backed `.jsonl` and `.ndjson`, with one JSON
value per physical line. An array on one line is one record, not one row per
element. Standalone `.json` documents, multiline text logs, compressed JSONL,
OTLP protobuf, and Chrome/Jaeger trace JSON are not drop-in formats. See the
[format boundary](docs/format-and-profile-boundaries.md) for how these differ.

Semantic profiles are additive. They can identify common Codex, Claude Code,
Pi, Kimi Code, OpenTelemetry, application-log, and Agent fields, but unknown
records stay available through the generic view. The observed Claude and agent surface
rules are compatibility behavior, not a promise that a producer's private
schema is stable.

## Roadmap Preview

Next release target: **Export as Markdown**, defaulting to clean conversation
text and the applied filter. Tools, diffs, and metadata stay opt-in, and raw
JSONL export stays separate. See the [product roadmap](docs/roadmap.yaml).

The next architecture work is staged and evidence-led:

- [Runtime-bounded decomposition and toolchain ownership](docs/decisions/035-architecture-decomposition-and-toolchain-ownership.md)
  keeps the extension host, Webview, engine, profiles, and native scanner under
  explicit ownership while preserving the current facade.
- [Architecture evolution slices](docs/decisions/039-architecture-evolution-slices.md)
  proposes barrel export isolation, test colocation, and staged vertical
  migration as small reversible steps.
- [Acceleration roadmap](docs/acceleration-roadmap.md) measures optional native
  scanning and future query work against the portable implementation before
  any capability becomes a default.

These are roadmap decisions and experiments, not promises to mutate source
files, add a network service, or split the product into packages before a
second consumer and release contract justify it.

## Documentation

The guides below live in the source repository. They are not bundled in the
VSIX. The packaged README links to them at the package's source commit.

- [Quick Start Guide](docs/getting-started/quick-start.md)
- [FAQ](docs/troubleshooting/faq.md)
- [Import Source Guide](docs/features/import-source.md)
- [Settings Reference](docs/configuration/settings-reference.md)
- [Dataset Intake Tools](docs/dataset-intake.md) — checkout-only CLI and notebook
  for preparing local JSONL with provenance; not part of the extension runtime.

- [Showcase: scenarios, feature evidence, and real-data readiness](docs/showcase.md)
- [Product documentation map](docs/README.md)
- [Format and profile boundaries](docs/format-and-profile-boundaries.md)
- [Decision records](docs/decisions/README.md)
- [Reliability service levels](docs/reliability/service-levels.md)
- [Security threat model](docs/security/threat-model.md)
- [Release and publication notes](docs/marketplace-publishing.md)
- [Changelog](CHANGELOG.md)

## Development

The repository uses the Node version declared by .node-version and the pnpm
version declared by package.json.

    pnpm install --frozen-lockfile
    pnpm check:contract
    pnpm check:typescript-erasable
    pnpm check:typescript-gates
    pnpm check:typescript-tests
    pnpm typecheck
    pnpm test
    pnpm build

## License

JsonlView is available under the [MIT License](LICENSE.txt). Third-party
licenses and notices are listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
