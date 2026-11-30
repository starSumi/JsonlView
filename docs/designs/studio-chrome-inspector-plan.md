---
id: "studio-chrome-inspector-plan"
path: "docs/designs/studio-chrome-inspector-plan.md"
title: "Single Studio Chrome and Inspector Implementation Plan"
kind: "design"
status: "active"
owner: "product"
tags: ["studio", "app-shell", "inspector", "reader", "accessibility"]
evidence: ["source:src/webview/sessions-workbench.tsx", "source:src/webview/App.tsx", "source:src/webview/features/studio-reader/StudioReader.tsx", "source:src/extension/views/studio-reader-attachments.ts", "decision:093-persistent-studio-reader-attachments"]
revisit: "when presentation placement needs document data or changes attachment lifetime"
rollback: "revert this presentation integration and its tests together; preserve source files, grants, metadata and native document routing"
---
# Single Studio Chrome and Inspector Implementation Plan

Scope: C2 presentation/lifecycle integration. The reviewed design is implemented
through the existing owners described below. The existing
reader, catalog, query, transport and Host authority owners remain authoritative.
No dependency, global store, source-format or native document-routing change.
Status: implemented in source; installed-Host qualification and acceptance remain
pending and are separate from this design contract.

## Presentation contract and write owners

The shell owns exactly one Inspector container, open preference, logical
Record/Session selection, raw preferred width, measured layout and local close. App
remains the sole writer of record selection, detailOpen, GET_DETAIL/cancellation,
lineage, last record subview and source-generation invalidation. The existing
reader-owned tab strip is projected into the shell with Session info appended;
no effect copies App.detailTab to shell state. Session metadata remains
owned by the workbench's selected catalog object, distinct from physical records.

Add a typed, optional `AppProps.studioInspector` seam in
`features/studio-reader/presentation.ts` with this shape:

```ts
interface StudioInspectorPresentation {
  readonly recordHost: HTMLElement | null;
  readonly tabsHost: HTMLElement | null;
  readonly recordVisible: boolean;
  readonly sessionSelected: boolean;
  register(actions: { open(): void; close(): void }): () => void;
  openRecord(): void;
  close(): void;
  selectRecord(): void;
  selectSession(): void;
}
```

`StudioReader` receives this shell projection and passes it to App. Registration
and open intents capture the exact attachment address and current document /
generation / epoch; stale callers are ignored. Registration cleanup compares the
exact registered object before clearing it. App callbacks use current refs rather
than causing registration on every record response. No row, RecordRef, detail
payload or session metadata is copied into the shell's presentation state.

The only tab row is `Tree / Raw / Derived / Bytes / Lineage / Session info`.
There is no parent Record/Session row, Detail workspace or second tab strip.
Shell logical selection is Record or Session info; App.detailTab is the sole
record-subview owner. The projected existing strip combines these directly:
`sessionSelected ? 'session' : detailTab`. Selecting a record tab uses App's
existing SET_DETAIL_TAB and shell `selectRecord()`. If an earlier Inspector close
interrupted the record view, this explicit activation invokes App's registered
`open()` to restore its valid selection or guarded request path. Selecting
Session info calls `selectSession()` without changing detailTab. With no reader,
the shell renders the same six-tab empty strip, record entries disabled; never
both strips. Explicit row detail opens Record and restores App's last subview.

App/WorkspaceSurface render the existing record body into the stable `recordHost`
using a portal. An embedded DetailDrawer body has no second dock, resize boundary,
local X or independent focus lifecycle; native rendering retains its standalone
wrapper. Both mode bodies remain mounted and hidden/inert when inactive, preserving
their own tab/tree/scroll state within the current semantic identity. A new
attachment always starts fresh; no URI-keyed record-state cache is introduced.

| Event | Single authoritative transition path |
| --- | --- |
| Explicit row/detail action | Existing App request/selection path acquires its detail intent, then calls `openRecord()` synchronously; shell opens the last valid record subview. |
| General Inspector toggle | Restore last valid selected view, including Session info; when a record view needs opening invoke current registered `open()` once. No selection renders a bounded empty state. |
| Shell close, record outside-dismiss or idle Inspector Escape | Shell clears visibility and invokes current `close()` once; App alone cancels its request/detail/lineage intents and dispatches embedded-only HIDE_DETAIL. This preserves bounded current detail and subview presentation under existing identity fences. Native CLOSE_DETAIL still clears its payload. Record responses cannot reopen shell. |
| Record subview / Session info switch | Preserve last record subview, tree expansion and scroll plus independent Session info scroll. A record tab explicitly resumes App's closed record view if needed; an already-open record uses its retained data. No query, source open, Navigator rebuild or detailOpen mirroring. |
| Automatic hydration / late detail reply | Existing App fences apply; publication never calls `openRecord()`. An explicit close stays closed. |
| Reader retirement/replacement | Exact attachment unregisters and cancels through existing unmount/runtime disposal. Old cleanup cannot remove new actions or content. |

Without an available reader, record tabs are disabled with truthful empty or
unavailable content; Session info remains usable. Existing source invalidation
and record identity still clear retired data. Selected Session info cannot label
physical records. Tab accessibility uses one manual-activation tab list.

The presentation object is not an authorization port. Record reads still use
the existing explicit App source and request identity. Mount keys depend on
attachment identity only, never Inspector mode, visibility, width or workspace.

Embedded HIDE_DETAIL sets detailOpen false and clears recovery read intent,
without clearing the current bounded detail or unmounting DetailDrawer. The
embedded drawer stays mounted for its attachment, so tree expansion and scroll
survive hide/reopen. Existing source/profile/record invalidation still clears or
marks it stale; retirement unmounts it. Hidden record presentation suppresses
automatic hydration/recovery reads. Reopen uses current valid retained data or
the existing guarded request path; it never treats retention as fresh authority.
Disable App's embedded useDetailEscape and outside-pointer close listener;
the shell routes those explicit close intents once to the registered action.
Disable the embedded drawer's independent useModalFocus restoration; shell
focus ownership handles hide/close. Native handlers and CLOSE_DETAIL are unchanged.

## Chrome, geometry and interaction

- Delete the entire redundant workbench header row. Extend the existing
  `StudioWorkspaceTabs` with optional leading/trailing control slots; shell
  layout buttons remain available with zero tabs and with either pane closed.
  Embedded document headers suppress only their two shell layout controls;
  Table, Timeline, Schema, Problems, profile, follow and query tools remain.
- Sessions rail activates the Sessions route and opens navigation when needed;
  clicking it while navigation is visible does not close it. Pane title/X stay.
  Explicit layout toggles use one effective-visibility arbitration path. Glyphs,
  aria-expanded and aria-controls reflect that effective state.
- Replace the fixed metadata column with one shell Inspector and one shared
  pointer/keyboard separator. Reuse the detail splitter's 460px primary-area /
  5px boundary constraints and measured container width, accounting for in-flow
  left navigation. Use existing 760px navigation and 800px reader geometry rules
  against their actual containers; do not introduce a fixed 768px viewport rule.
- Persist only shell visibility, logical selected view and raw preferred width through the
  workbench's VS Code state boundary. Measured clamping never writes the raw
  preference, including zero-size hidden measurements. Remove embedded geometry
  duplication; the native App keeps its existing local detail geometry owner.
- One shell nonmodal focus lifecycle restores the current visible invoker or a
  visible tab/rail fallback, never an inert reader. Switching views does not
  steal focus into a hidden body. Inspector Escape handles only its active
  scope; nested query/menu/resize Escape retains priority. Outside-pointer
  dismissal recognizes shell tabs/rail/Inspector and its separator before
  capture can cancel a drag; unrelated reader content keeps existing dismissal.
- The Navigator remains mounted under the same shell/tree owners. Opening a
  reader cannot reset root rows, branch pages, scope, selection, focus, width or
  nonzero scroll; Inspector operations cannot list/refresh the catalog.

## Selection, pending, failure and native semantics

Keep selected catalog `{sourceId, generation, nativeId}`, pending open request,
attached reader and physically confirmed reader separate. Session info labels
the selected catalog target and its opening/failure state. Record views label
the actual attached source and exact current physical record.

The current Host prepares/validates B while A remains active, then retires A
as `superseded` before installing B and before B's READY/reveal/SHOWN. Preserve
that smallest correct policy. Before retirement, B pending/failure can leave A
readable with A's title. After retirement, do not retain A's rows or pretend its
grant/controller remains live: B is truthfully attached/opening, then confirmed
only by matching SHOWN, or unavailable on failure. The confirmed catalog marker
retains the existing superseded-retirement semantics; it is not proof that A's
retired record UI remains available. No transactional two-reader Host rewrite.
Failures retain the failed target's bounded identity/status independently of the
physical reader. Late open/reveal/detail replies cannot relabel another owner.

Ordinary native direct-open JSONL keeps its real URI, custom-editor lifecycle,
one self-sufficient local control set and current detail/resize owner. It does
not become a Studio reader to inspect a row. If session information is offered
without a catalog association, it explicitly says unavailable; URI matching is
not an association or authorization. Existing native Sessions handoff is separate.

Native activation remains bounded by observed Host events. An Explorer gesture
on an already-active editor may not produce a new selected Tab/URI event or a
new activation revision; that gesture has no promised workspace reset. An
installed-Host check must capture the actual event and revision before proposing
a change to that separate owner.

## Adopt / adapt / reject the four-slice input

| Input | Decision | Product rationale |
| --- | --- | --- |
| Orthogonal chrome, catalog/reader, Inspector and reader-workspace ownership | Adopt | Keep those logical boundaries using existing React/reducer owners. |
| One dock with independent mode-local views | Adapt | Flatten into the existing record tab row with Session info appended; keep independent physical-record and catalog identities. |
| Retain A throughout every B failure | Adapt | Supported before Host retirement only; afterwards show truthful pending/unavailable state. |
| URI-only state buckets and confirmedReader rows/sessionMeta aggregate | Reject | Attachment/document/generation/epoch and RecordRef fences remain canonical; no duplicate document truth. |
| Catalog scroll under reader lifetime | Reject | Stable shell/Navigator owns catalog viewport and branch/root state. |
| Fixed 768px, localStorage, global Zustand and new AbortController orchestration | Reject | Reuse measured geometry, VS Code persistence and existing request/cancellation owners; no evidenced library gap. |

## Files, milestones and verification

| Milestone | Owned files and discriminating checks |
| --- | --- |
| M0: reviewable plan | This document; independent review before runtime edits. |
| M1: typed projection and chrome | `runtime/app-runtime.ts` only if navigation typing needs a presentation flag; `features/studio-reader/{presentation.ts,StudioReader.tsx}`, `App.tsx`, `features/app-shell/{StudioWorkspaceTabs.tsx,AppWorkspaceHeader.tsx}`, `widgets/workspace-header/workspace-header.tsx`. Embedded/native header and exact-owner registration tests. |
| M2: one Inspector | Focused shell component/hook under `features/app-shell/`; `sessions-workbench.tsx/.css`, `state.ts` (embedded HIDE_DETAIL), `features/workspace/WorkspaceSurface.tsx`, `widgets/detail-drawer/` and focused shared interaction hooks. One container/tabstrip/boundary/X, view state retention, no auto-reopen, pointer/keyboard resize and focus tests. Extract cohesive layout from the large composition roots; do not raise code-size baselines. |
| M3: lifecycle regressions | Extend workbench/App hook-host and runtime suites: A pending B failure before retirement; replacement then B unavailable; rapid A/B/C and stale unregister/detail; close during hydration; branch/root/selection/scroll continuity; raw width across A/B/A; narrow arbitration; all-tabs-closed recovery; native direct-open controls and URI routing. |
| M4: product closeout | Update AGENTS architecture contract, relevant ADR/design and changelog; run focused behavior tests plus every normal-change mandatory command, baseline-scoped changelog and docs-index checks. Stage exact owned files and commit; report commit/tree and source/test evidence only. |

Risk is presentation lifetime, focus/capture ordering and geometry projection,
not source authorization. Existing Host lifecycle tests are the authority oracle.
Source tests cannot establish installed Host/DOM qualification. GUI, packaging,
installation, promotion and push belong to separately assigned lanes. Rollback
is the exact integration commit revert with no state/source/grant migration.

The focused workbench, reader, detail, geometry and interaction suites exercise
the ownership and failure transitions above. The explicit-Chromium
`test/webview/studio-inspector.dom-smoke.mjs` check composes the actual App,
shell and portal with a synthetic runtime. It checks one flat strip, retained
tree nodes, expansion and wheel-driven scroll, interrupted record reactivation,
and unavailable-reader fallback. Its output belongs outside the product checkout.
These source and synthetic DOM checks do not establish installed-Host acceptance.
