---
id: "093-persistent-studio-reader-attachments"
path: "docs/decisions/093-persistent-studio-reader-attachments.md"
title: "Persistent Studio and Reader Attachments"
kind: "decision"
status: "accepted"
owner: "product"
tags: ["sessions", "studio", "reader", "host-lifecycle", "authorization", "compatibility"]
evidence: ["source:src/extension/extension.ts", "source:src/extension/views/sessions-workbench-provider.ts", "source:src/extension/views/studio-reader-attachments.ts", "source:src/experimental/session-navigator/session-navigator-service.ts", "source:src/shared/contracts/studio-reader.ts", "source:src/webview/features/studio-reader/runtime.ts", "test:test/extension/views/sessions-workbench-provider.test.ts", "test:test/experimental/session-navigator-lifecycle.test.ts", "test:test/shared/studio-reader.test.ts", "test:test/webview/studio-reader-runtime.test.ts"]
revisit: "when Studio ownership, attachment bounds, visibility recovery or explicit operation targets change"
rollback: "revert the persistent Studio integration to the preceding C14 native/embedded reader behavior without migrating files, source grants, settings or metadata"
---
# ADR-093: Persistent Studio and Reader Attachments

## Pressure

Opening successive sessions must preserve the left rail's tree, selection,
scroll position and preferred width. Recreating an editor shell for every
selection gives those controls a document lifetime even though they belong to
the session workspace. This decision supersedes ADR-092's concrete-session
reader routing, Sessions-only workbench and reader/context lifetime, including
later amendments within that scope. Its active-editor Sessions navigation and
fallback, shared Navigator and authorization boundaries remain.

## Invariant

Opening a concrete session reader always uses one persistent editor-area
Studio. A session selected in a native JsonlView editor may hand off to that
Studio once. Later session selections replace the attached reader while the
Studio shell and left rail remain mounted. Clicking a concrete session opens
its reader directly; metadata and diagnostics remain secondary actions.

Showing Sessions navigation keeps the existing route: reuse the active
JsonlView SPA when available, otherwise reveal the singleton workbench.
Revealing that rail and opening a particular session reader are distinct actions.

Direct native JSONL opens retain their real file URI and existing custom-editor
lifecycle. The Studio panel is a workspace container; it never manufactures a
JSONL document URI or substitutes its panel identity for a source identity.
Source files remain read-only and authoritative.

## Owner

| Owner | Responsibility |
| --- | --- |
| `SessionNavigatorService` | Sole catalog, registration, source authorization, refresh and polling owner; validate the selected target and its one-shot open lease. |
| `SessionsWorkbenchProvider` | One Studio panel and consumer generation; visibility, native-to-Studio handoff and transfer of the selected-target lease. |
| `StudioReaderAttachments` | Real-URI document/controller lifetime, bounded pending opens, attachment addressing, source validation, suspension and retirement. |
| Existing document services | Reads, query, detail, reveal and explicit operations through their existing Host authorization and cancellation paths. |
| Studio reader runtime | Address-scoped transport and reader UI lifetime, current selection presentation and physical reveal acknowledgement. |
| Shared workspace-tab model and its two view owners | Version-1 presentation transitions; the native JsonlView App and singleton Studio each retain their own allowed routes, drafts and pending state. |
| Shared contracts | Serializable reader addresses and message guards; no catalog or authorization policy. |

Studio and native editors share the existing Host services. Neither the Studio
shell nor the reader creates another Navigator, catalog, grant store or query
engine. MCP keeps its separate explicit access grants and operation owner.
Navigator registration, metadata access and opening a Studio surface do not
grant MCP content access or broaden source access.

## Decision

### Route concrete session readers through the persistent Studio

The Sessions commands, navigation aliases and editor-title entry retain
active-JsonlView SPA reuse and the standalone workbench fallback. They reveal
Sessions navigation without selecting or opening a session reader.

A concrete session selected from either surface opens its reader in the
persistent Studio. A row selected from a native editor transfers its bounded,
one-shot selection lease to the Studio. That lease survives only the handoff it
authorizes and is released on completion, replacement, cancellation, timeout or
disposal. The destination rechecks current authority before consuming it; a
display locator alone cannot authorize an open.

The first native-to-Studio transition can change the editor frame. Subsequent
session selections use that same Studio shell. This continuity requirement does
not change the native Open owners for ordinary JSONL files, Collections or
Previews, nor does it migrate their files or grants.

### Keep workspace tabs separate from reader authority

The native JsonlView App and singleton Studio use one shared version-1 tab
presentation model. `opened` contains ordered workspace routes, `pinned` records
the open pinned routes, and `active` is an open route or null. Each view filters
restored routes through its own available set. A valid empty saved list stays
empty during restoration. If versioned state is invalid or absent, first
migrate eligible legacy `studioWorkspaceRoute` and `studioWorkspaceTabs`
presentation; otherwise use that owner's first-use defaults. This state
contains no reader identity, source grant or source data.

Pinning places a tab before unpinned tabs and protects it from single and bulk
close. Reordering stays within the pinned or unpinned group. Close actions cover
the current tab, other tabs, tabs to either side and all unpinned tabs. Closing
changes presentation and retains the owning view's drafts and pending state;
existing Host lifecycle, visibility and authority checks continue to apply.
Reopen selects a closed route without replaying a native file open, source
authorization, intake action or mutation. With every tab closed, the empty
workspace keeps the left command entries available to open a route again.

The left Navigator owns its visibility and saved open preference independently
of the right workspace. Right-workspace activation, close, fallback and a null
active route must not hide it or replace its tree instance. Preserve its page,
disclosure, selection, scroll and preferred width across those transitions;
restore its saved state independently of the right workspace on reload.

The workspace-tab owner handles focus when Query closes: focus a visible
successor tab, or the left command rail when the layout is empty. Do not restore
focus to a hidden or closed workspace's grid or trigger. Existing non-workspace
dialogs retain their own focus-restoration behavior.

### Select Document for observed native activation

The native-entry amendment makes fresh native activation an explicit exception
to left-pane restoration. Ordinary workspace-tab transitions retain the
independent left owner described above.

Resolve a new native JsonlView editor into Document with its left pane closed.
A newer observed native-editor activation selects Document and closes that pane
once. Explicit resource and Sessions navigation intents retain their own
presentation and precedence; a Sessions entry can reopen navigation after a
native activation. Persistent Studio session changes preserve its existing left
open preference. Background messages, repeated OPENED delivery and READY
handshakes preserve the user's chosen workspace and left preference. Tab
restoration and reopening do not supply a native activation or a new source grant.

This policy uses the editor/resource activation the Host can observe. It does
not classify an activation as an Explorer click. VS Code need not emit a new
view-state event when an already-active editor is clicked again, so that gesture
does not carry a promised workspace transition.

The private `OPEN_NATIVE_DOCUMENT` broadcast carries
`{ version: 1, viewId, revision }`: a resolved native view's UUIDv4 and a positive
safe-integer revision. Its HTML `data-native-document-activation` seed carries
the same marker. The native App consumes only a newer marker for its own view,
selects Document and closes the native left pane once, and retains the consumed
stamp in its own `vscode.setState` entry `studioNativeDocumentActivation`. A new resolved view
starts at revision 1; a Host without a valid seed keeps existing restoration.
Observed reselection retires the embedded reader and cancels its pending open.
The native App clears the attachment on accepting the activation stamp and
retains the reader revision so delayed receipts cannot restore a retired reader.
Same-seed reconstruction restores the saved left preference; duplicate, older or
other-view stamps do not reset it. The stamp grants no source access and performs
no physical reveal.

The observer tracks the active group's selected Tab and native URI, including
preview-URI replacement within one Tab. Immediate and READY delivery require
the selected group's column and exact native URI to match the destination
panel. READY can redeliver the current marker; unchanged selection, focus,
visibility changes, reconstruction, background OPENED and source updates do not
create a fresh revision.

### Distinguish catalog hints from authority changes

The two private Sessions change surfaces retain their existing version and
identity fences:

| Surface | Optional reason field |
| --- | --- |
| Embedded `SESSIONS_CHANGED` | Payload `{ version: 1, reason?: string }`. |
| Standalone `SESSIONS_WORKBENCH_CHANGED` | Optional `reason` alongside `protocolVersion: 1` and the Studio `generation`. |

When present, `reason` must be non-empty text of at most 64 UTF-16 code units;
malformed shapes remain rejected. Only `catalog-hint`, `catalog-page` and `catalog-refresh` select
their specific non-authority paths. A missing or any other valid reason retains
authority invalidation.
Only `revealSelected`'s stale-location update-available notification emits the
hint. A successful unchanged background probe emits no change event, refresh
or catalog generation change. Failed and cancelled probes retain the last
successful check and permit a later retry; they do not certify unchanged data.
Catalog refresh status, changed inventories and initial scans emit
`catalog-refresh`. The Host revalidates the actual attached document rather
than treating metadata invalidation as source revocation.

`CatalogSourceProbe` owns the shared background probe, last successful check
times and one-use fingerprints that match the current catalog baseline.
The Navigator service retains polling eligibility and refresh dispatch. If a
change listener synchronously retires the probe, its notification does not
start a refresh for the retired scope. Retirement clears pending fingerprint
observations before cancellation listeners run. The most recent successful
check time and the catalog's update-available status remain available.

Claude probe and scan fingerprint the same complete bounded stat inventory,
including sidecar size and modification time; probe reads no transcript or
sidecar body. Entity pages and discovery budgets retain their existing bounds.
Grant, trust and enablement changes and unknown notifications keep authority behavior.

A hint retains the admitted reader, confirmed current item and current-page
state. It marks metadata dirty and uses the existing active/idle refresh guards
without cancelling a pending right-workspace action. Authority changes still
invalidate reader/current state. Both delivery owners coalesce with priority
`authority > catalog-refresh > catalog-page > catalog-hint` and retain a failed delivery for its
current owner; stale owners cannot
publish into a later panel or document. Required authority delivery must be
accepted before reader admission. This distinction adds no grant or source
identity and does not relax target revalidation.

In embedded Sessions, a row open can overlap a catalog list read. The list
clears its busy state when its page arrives unless a blocking Sessions action
is still pending. Row opens report their own result independently of that state.

### Preserve the acknowledged physical reader across catalog changes

Loading or failing to read a continuation page is not an authority change.
The Navigator returns a discriminated Host-only result; only a successful
guarded `appendSnapshot` creates a commit fact and emits `catalog-page`.
The fact records that flight's opaque owner, source epoch, from/to generation,
expected and resulting cursor, fingerprint and service-owned current check.
All joined callers observe the same fact. It is never serialized, persisted or
used as a source grant. Page status belongs to the exact source/flight owner;
old catch/finally work cannot clear a newer cursor flight or refresh status.
Release those owners before publishing the one page notification.

Catalog generations authorize new catalog actions, not the lifetime of an
already acknowledged physical document. Navigator's accepted-target source
guard checks live enabled source grants and any source-only additional grant.
Pending opens, initial attachment/reveal and transferred one-shot handoffs
additionally require their exact current catalog location and generation.
Old open/list/cursor requests remain rejected. Keeping a reader does not
renew its catalog inspection intent or expose cached metadata as current.

On a page/refresh notification, StudioReaderAttachments reobserves the exact
acknowledged document with IntegratedJsonlSession's existing physical-source
check, joins overlapping observations for that attachment, and rechecks current
owner and source authority after the await. Actual source failure or revocation
retires that exact address. A late observation for A cannot retire B. Hidden
admission and the existing validated resume boundary remain unchanged.

The workbench no longer opens a document after a catalog commit and has no
page-driven restore/retirement intent. A catalog generation, missing row,
changed anchor or changed catalog location alone cannot clear valid A records.
An explicit user open still resolves and validates the current selected target
and replaces the reader through normal READY/render/SHOWN. A commit reports
accepted; non-commits retain unavailable/stale/cancelled/failed. The commit fact
is optional catalog evidence and cannot authorize or retire a reader.

Both shells retain their tree and shell preferences, mark the catalog dirty,
and refresh affected expanded branches against current generations without
old parent or cursor authority. Internal catalog reads retain user attention;
real route input advances it. Reader-local query, filter, detail and reading
state retain their original attachment. Do not use OPEN_EMBEDDED_SESSIONS to
reopen it or create a cross-document state store.
Existing local output logging records only fixed retirement causes and
continuation outcomes, without source paths, labels or content.

Verify four finite pages, including two eager Claude pages and explicit third
and terminal fourth pages with one physical attachment and continuing row
reads, old generation rejection, failures, joined validation, late source-status
cleanup, route/hide/newer B during validation, revocation, unchanged physical A
despite metadata relocation and actual physical replacement. Pending native
opens retain their original catalog-generation fence.
These component tests remain separate from real DOM geometry and installed
Host acceptance. Page-driven reopen was rejected because it discards valid
reader state and couples metadata membership to document lifetime. Retaining
old catalog authority was rejected because it would admit stale new actions.
Roll back reason classification, reader/source guards and continuation together;
no file, grant, setting or catalog-schema migration is required.

### Bound reader attachment lifetime and identity

The Host owns at most one active reader attachment and one supersedable pending
open per Studio. A later selection cancels the previous pending open and fences
every late continuation. Preparation uses the selected source's canonical real
URI and the existing document/session pipeline. Recheck source identity and
authorization after asynchronous preparation and before publication.

| Identity | Rule |
| --- | --- |
| Studio `generation` | Fresh for each panel generation; disposal retires its consumer and all reader work. |
| `attachmentId` | Fresh for every new attachment, including A to B to A; never reuse a fixed reader consumer ID. |
| `navigationRevision` | Monotonic within the Studio generation; superseded opens cannot publish through a later revision. |
| Source `documentId`, `generation`, optional `epoch` | Existing document snapshot fences, independent of the Studio generation and attachment ID. |
| Selected source/session identity | Validated by the Navigator and the transferred lease; a pending label or locator is never authority. |

Reader requests and Host messages must match the entire current attachment
address as well as the existing document snapshot checks. Retiring an attachment
cancels its controller, channels, timers and operation ownership. A hidden or
disposed generation cannot admit work or publish a late result.

The reader uses the existing READY, bounded rows/query/detail and reveal
lifecycle through its private address-scoped channel. Delivery or attachment
creation alone does not mean a session is shown. Publish the current session
marker only after the matching authorized reader confirms the physical reveal.
While a new target is loading, retain the last confirmed marker; rejection,
cancellation or a stale acknowledgement cannot confirm the pending target.

The stable Studio shell retains Inspector visibility, logical Session info or
record selection and raw width preference through its existing Webview state
boundary. Shell geometry records explicit pointer, keyboard and reset input;
viewport constraints clamp the displayed width without replacing the preference.
A typed attachment-scoped presentation port places the existing App-owned record
tabs and body in stable shell hosts. Query, record selection, detailTab, rows,
requests and authority keep their fresh attachment lifetimes. Native JSONL
editors retain their existing per-view persistence and local detail owner.

The private `STUDIO_READER_RETIRED` envelope accepts `superseded` and
`unavailable` as optional reasons. Absence means `unavailable`. A validated
replacement keeps the last confirmed marker while it loads. Terminal
retirement clears its confirmation or the one it displaced, even without a
catalog-change event. A late retirement for A cannot clear B.

For a ready, visible native panel, the Host retries a failed retirement once
while the panel is still ready and that exact retirement remains pending.
When a hidden native panel receives a fresh READY, the Host retries any pending
retirement delivery before the native reader becomes available for commands.
Export, rebuild and current-resource queries target the reader shown in the
selected split. For scoped export, only the selected reader can supply its
delivered query and record-selection evidence.

### Retain only the singleton Studio context

Context retention applies to this singleton Studio so its bounded shell and
accepted reader runtime can survive hiding. It does not enable retention for
every native JSONL editor or preserve authorization as UI state.

On hidden or inactive state, stop reader admission, cancel active reader work
and pending opens, and withdraw that consumer's Navigator attention. The
retained reader sends no requests while hidden. A visible consumer regains
attention only when it is also active.

Before active reader state or work resumes, the Host revalidates current trust,
source authorization and the actual observed source. Resume the retained
attachment/runtime only after that check; require a fresh READY handshake so
stopped work can restart against current Host state. A cancelled or stale resume
cannot reopen admission. A revoked grant, changed source or failed validation
retires the affected reader and clears its source-dependent presentation.

Disposal releases the panel's consumer, attachment, pending handoff and reader
resources. Reopening creates fresh panel and attachment identities. Shell state,
pending restoration locators and retained DOM never become grants.

### Bind every operation to its explicit current target

Reveal, text open, export and other reader operations carry the exact native
document target or current Studio attachment that authorized the action.
Resolve and recheck that owner at operation admission and before effects or
publication. Preserve each operation's existing source, query/selection,
generation, epoch, cancellation and confirmation requirements.

If the required current target is unavailable or no longer authorized, reject
the operation. A suspended Studio attachment admits no new reader work; native
targets retain their existing admission checks. Do not fall back to a previously
active native editor or another Studio attachment. With Studio reading B and a
background native editor A, an action for B must never export, reveal or inspect A.

## Alternatives

Opening each selected session in another native editor preserves the
document-shell lifetime that caused the navigation discontinuity. Rebuilding a
Studio shell per selected session has the same problem. A synthetic JSONL
container gives the panel a false source identity. Separate catalog or grant
services would duplicate ownership. Retaining every editor adds lifetime and
resource scope beyond the singleton workspace. These alternatives are rejected.

## Probe and Evidence

### Sessions branch pages

The shared tree keeps its root query, root cursor stack and root cohort while
inserting a source or parent page beneath the addressed tree item. Source and
session disclosure and Browse cached sessions address branch-local cached
pages. They preserve the root query, sibling roots and active document.
Concrete session activation keeps its direct open; Enter activates once,
Space/arrow keys and the dedicated button control disclosure. One effective
boolean drives the visible glyph, ARIA and group visibility at all levels.
Source and session generations still come from the authorized catalog.

The app-shell tree page projection keys branch pages by provider, source,
generation, parent and sort, with a fresh local request token for every page.
Retain at most 32 branch pages and eight cursor locators per page, and serialize
reads through the existing Sessions read lane. A sibling expansion queues
behind the active branch. Root paging retires active and queued branch reads;
collapse retires its descendant requests while retaining authorized cached
rows and disclosure choices. A root refresh prunes unreachable pages and
refreshes retained open branches. Authority, source generation, explicit scope
and sort changes clear or prune the affected pages; stale replies cannot
replace roots or reopen a branch.

The existing list request supplies its source, parent and cursor; its request
ID supplies response correlation. No wire shape or grant changes. A consumer
declaration admits list requests for an independently authorized source under
the same provider, sort and revision, independently of its selected root page.
Open/load-more retain exact attention scope and resolve their explicit selected
source/generation; root scope does not constrain displayed sibling identity.
Refresh and mutation scopes remain exact. Recheck both live
registered and enabled source settings after awaited row projection before
publication. Presentation scope never grants a source.

Global drill-down navigation was rejected for disclosure because it removes
the parent cohort and root pagination. Unbounded concurrent branch requests
were rejected because the existing Host read lane has one latest owner. Probe
both UI controllers with root/sibling/local aggregate fixtures, nested keyboard
disclosure, sibling queueing, collapse, root/branch late response ordering,
bounded retention and deferred source revocation. Roll back the branch-page
projection and list-only admission together; no persistent migration is needed.

The source and test paths in the metadata identify implementation owners and
reproducible checks. Verify repeated A to B to A navigation with fresh reader
addresses, latest-selection cancellation and the active/pending bound. Exercise
hidden-stop and validated resume, grant revocation, source replacement, stale
messages, failure and disposal. Verify that current markers require a matching
physical reveal. Superseded retirement preserves the last confirmed marker.
Terminal retirement clears its confirmation or the one its replacement
displaced without requiring a catalog change. A late A retirement leaves B
intact. Verify recovery from a failed native retirement on reselection,
authority change and reader replacement, and that reader operations cannot
fall back to another target. Keep Sessions command navigation and direct
native real-URI opens in the compatibility checks.

Verify the shared tab transitions in both view owners: pin and reorder, every
bulk-close scope, valid empty restoration, route-only reopen and retained drafts
or pending state. Verify Document activation on new native resolution and an
observed native-editor/resource activation, with no repeated switch from
background OPENED or READY. Keep these checks separate from physical reader
reveal, installed-Host acceptance and package evidence.

### Present one Studio Inspector

The workspace-tab row owns the sole Studio layout controls; the redundant
workbench header and embedded reader layout toggles are removed. Sessions rail
activation opens navigation without toggling it closed. One Inspector container,
close action and measured resize boundary present the existing flat record tabs
with Session info appended. See
[the implementation contract](../designs/studio-chrome-inspector-plan.md).

App remains the only record-detail and lineage owner. Embedded close cancels
its current reads with HIDE_DETAIL while retaining bounded current detail and
mounted tree/scroll state. Hidden record presentation cannot trigger automatic
hydration or recovery; explicit record reactivation uses App's guarded path.
Native CLOSE_DETAIL still clears its payload. Presentation registration and
cleanup require the exact current attachment; late replies cannot reopen or
relabel another reader.

Selected catalog metadata, pending opens, attached sources and physically
confirmed readers remain separate. The existing Host retains A during B's
preparation, then retires A before B's attachment/reveal. After that retirement,
failure shows the pending or unavailable target without cached A records. This
presentation amendment adds no two-reader transaction or authority store.

Session info retains an exact `(sourceId, catalog generation, nativeId)`
inspection intent separately from the physically confirmed current reader.
Resolve its fields only from the enabled, accepted source projection and an
exact authorized root or branch row, including provider and generation. An
absent, off-page or obsolete-generation target remains unavailable without
cached fields or additional reads; a matching accepted page may resolve it. A
valid cold SHOWN may seed automatic intent. A new external presentation
retires older metadata and captures the latest explicit owner and physical
attachment baseline; late SHOWN cannot replace a newer explicit intent, even
after its request terminates, or bind the preceding attachment to that
presentation. A direct same-session restoration without a new presentation may
adopt a fresh catalog generation only after its later matching physical SHOWN
under the retained confirmed-reader owner, with no newer explicit intent,
presentation or authority invalidation. A generation page alone cannot
retarget intent. These rules leave physical-current acknowledgement and
existing reply fences unchanged.

## Boundary

This record selects product behavior and ownership. Execution results,
installed-Host observations, packaging and release acceptance remain separate
evidence. It changes no file format, source bytes, source-grant persistence,
MCP authorization contract or metadata schema.

## Revisit Trigger

Revisit when multiple concurrent Studio readers are required, when panel or
attachment identity changes, when visibility recovery needs another authority
boundary, or when an operation cannot express its exact current target.

## Rollback

Revert the persistent Studio reader handoff, attachment integration and singleton
retention together to the preceding C14 native/embedded reader behavior. Restore
ADR-092's applicable reader behavior explicitly and update the Unreleased entry
and documentation index. No source file, grant, settings or metadata migration
is required. Retire in-memory Studio consumers and attachments during reload;
preserve Sessions navigation, independent MCP access and command compatibility.
