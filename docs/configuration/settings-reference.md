---
id: "settings-reference"
path: "docs/configuration/settings-reference.md"
title: "Configuration Settings Reference"
kind: "guide"
status: "active"
owner: "product"
tags: ["configuration", "settings", "reference"]
evidence: []
revisit: "when new settings are added or defaults change"
rollback: "update this reference when settings are deprecated"
---
# Configuration Settings Reference

Open VS Code Settings and search for `jsonlView`, or edit the applicable `settings.json`.

## Execution policy

Set `jsonlView.executionPolicy` in user or remote machine settings. The host reads the explicit machine value. Workspace, folder, and environment values cannot select the policy. The settings UI shows `production` as the default.

| Policy | Scanner default | Local logging | Semantic probe | OTLP |
| --- | --- | --- | --- | --- |
| `production` | `off` (portable Node) | Existing output | Deferred | Off when explicitly selected |
| `diagnostic` | `auto` | Existing output plus effective-policy trace | Deferred | Requires machine opt-in and a valid machine endpoint |
| `benchmark` | `on` with existing fallback | Existing output | During session open | Off |

An unset policy uses production defaults and honors a valid existing machine OTLP opt-in. An unknown policy uses production defaults and disables OTLP. Only the existing bounded query-duration metric can be exported. Changing policy updates OTLP in the current host and applies scanner, hydration, logging, and probe defaults to subsequently opened documents.

Explicit scanner, hydration, and auto-detection settings keep precedence over profile defaults. The highest explicit folder, workspace, or user value wins when valid. An invalid scanner value uses portable `off`; invalid hydration and detection values use their defaults. `profile.autoDetect: false` disables automatic probing in each policy. All profiles use 1 MiB row, 8 MiB page, and 16 MiB full-detail defaults. The engine retains its hard limits.

`pnpm benchmark:engine --file <path>` selects the same `benchmark` policy inside its standalone runner and retains the historical `off` scanner baseline for raw engine and trend measurements. Add `--profile-probe` to run a separate session-open sample that includes synchronous semantic detection and uses the profile's `on` scanner default. `--scanner off|auto|on` overrides either default for controlled comparisons. The runner reads no VS Code settings and starts no telemetry exporter.

## Hydration limits

| Setting | Default (bytes) | Range | Effect |
| --- | --- | --- | --- |
| `jsonlView.hydration.maxBytes` | `1048576` (1 MiB) | 64 KiB to 4 MiB | Automatic hydration limit for one record. |
| `jsonlView.hydration.fullMaxBytes` | `16777216` (16 MiB) | 1 MiB to 256 MiB | Limit for a full-record detail request. |
| `jsonlView.hydration.pageMaxBytes` | `8388608` (8 MiB) | 1 MiB to 256 MiB | Soft allowance for a visible page. A boundary record may exceed it to preserve progress. |

The Settings UI caps `jsonlView.hydration.maxBytes` at 4 MiB. The read-only
Operations Configuration panel checks the same range and marks out-of-range
values invalid there. For compatibility, the runtime accepts explicitly
configured integers from 1 byte through 64 MiB. Values outside that runtime
range fall back to the active execution policy's default.

Opening the detail drawer for a selected oversized record with a truncated
preview can automatically request the full record up to 16 MiB. Above that
threshold, choose **Show full record** to request hydration from the preview.
The click submits the request directly, with no second confirmation dialog.
Both paths remain subject to `jsonlView.hydration.fullMaxBytes`.

## Query and profiles

| Setting | Default | Effect |
| --- | --- | --- |
| `jsonlView.pageSize` | `100` | Requests 20 to 500 rows per viewport page. |
| `jsonlView.profile.autoDetect` | `true` | Suggests a semantic profile when bounded samples provide enough evidence. |

## Agent Sessions

| Setting | Default | Effect |
| --- | --- | --- |
| `jsonlView.sessionNavigator.enabled` | `false` | Enables the read-only Agent Sessions navigator. |
| `jsonlView.sessionNavigator.sources` | `[]` | Stores explicitly authorized local sources. |
| `jsonlView.sessionNavigator.sort` | `"activity"` | Accepts `"activity"`, `"created"`, or `"title"`. Source folder dates are never used as activity times. |
| `jsonlView.sessionNavigator.hideArchivedCollectionSessions` | `false` | Hides sessions with an archived Collection reference. Restoring the reference or removing its last Collection membership makes the session visible again. |

A source entry uses `provider` and `rootUri`. A Codex entry can also carry `stateRootUri` for the separately confirmed state location. See [Source authorization](../features/import-source.md#source-authorization).

## Native performance

`jsonlView.native.newlineScanner` defaults to `"off"` and accepts `"off"`, `"auto"`, or `"on"`. This is an experimental Rust newline scanner. Native failures fall back to the bounded Node implementation.

## Observability

| Setting | Default | Effect |
| --- | --- | --- |
| `jsonlView.telemetry.otlp.enabled` | `false` | Opts in to exporting query-duration metrics from the extension host. |
| `jsonlView.telemetry.otlp.endpoint` | `""` | Configures an OTLP/HTTP metrics URL ending in `/v1/metrics`. Use HTTPS or loopback HTTP. |

Both settings are machine-scoped. Workspace settings cannot enable export or override the destination. The older lowercase `jsonlview.telemetry.otlp.enabled` and `jsonlview.telemetry.otlp.endpoint` keys are deprecated and have the same manifest defaults.
An explicitly configured canonical key takes precedence; its lowercase alias is consulted only when that canonical key is unset.

When reading query timing diagnostics, use `engine_exec_ms` for elapsed engine
execution time. `read_wait_ms` also includes reads awaited during
`index_work_ms` and `snapshot_check_ms`, so adding those values would count
some time twice. `queue_wait_ms` measures the separate interval before engine
execution starts.

## ACP integration

| Setting | Default | Effect |
| --- | --- | --- |
| `jsonlView.acp.command` | `""` | Configures an optional local agent executable. |
| `jsonlView.acp.args` | `[]` | Supplies arguments to that executable. |
| `jsonlView.acp.timeoutMs` | `10000` | Timeout for each handshake or prompt request, in milliseconds. Range 1000 to 60000. |
| `jsonlView.acp.profiles` | No explicit manifest default | Configures optional local ACP v1 stdio agents. Each entry requires `id`, `label`, `command`, `args`, and `timeoutMs`. |

Use **JsonlView: Send Last Diagnostic via ACP** to choose an agent for the diagnostic. Cancelling agent selection starts no process. See [ACP diagnostics](../../README.md#external-read-only-mcp).

ACP settings are restricted in untrusted workspaces. Configure up to 16 local
ACP v1 profiles over stdio. If `jsonlView.acp.profiles` is unset, the legacy
single-agent settings can supply a profile. An explicit `[]` disables that fallback.

For example, replace `my-acp-adapter` with a local executable that supports ACP v1 over stdio:

```json
{
  "jsonlView.acp.profiles": [
    {
      "id": "diagnostics",
      "label": "Local diagnostic agent",
      "command": "my-acp-adapter",
      "args": [],
      "timeoutMs": 15000
    }
  ]
}
```

Use unique profile IDs. An ID starts with a lowercase letter or digit and can
then contain lowercase letters, digits, periods, underscores, and hyphens.
The optional `adapterId`, `executionTarget`, `protocolVersion`, and `transport`
default to `generic.acp-v1`, `local`, `"1"`, and `stdio`, respectively.

## Experimental staged mutation

`jsonlView.experimental.stagedMutation.enabled` defaults to `false`. The experiment requires a trusted workspace, separate source authorization, and an explicit action. Source files stay unchanged in this revision.
