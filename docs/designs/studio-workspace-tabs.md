---
id: "studio-workspace-tabs"
path: "docs/designs/studio-workspace-tabs.md"
title: "Studio Resource Workspaces"
kind: "design"
status: "active"
owner: "product"
tags: ["app-shell", "sessions", "collections", "previews", "navigation", "accessibility"]
evidence: ["source:src/webview/features/app-shell", "source:src/webview/sessions-workbench.tsx", "source:src/shared/contracts/studio-resource-origin.ts", "test:test/webview/studio-resource-return.test.ts", "test:test/webview/app-shell.dom-smoke.mjs", "decision:092-sessions-spa-and-activitybar-lifecycle"]
revisit: "when resource pagination, editor reconstruction or workspace ownership changes"
rollback: "revert resource workspace composition and locator replay together; preserve metadata, source grants, original files and existing native open owners"
---
# Studio Resource Workspaces

Collections, Agent Sessions, Previews and Document have independent center tabs.
History, Import, Query, MCP Operations and reader diagnostics enter the same
workspace system from the command rail. This replaces the previous Sessions
drawer subnavigation. The selected Variant A defines composition; product data,
authorization and commands remain owned by their existing adapters.

## Functions and relationships

| Workspace | Left context | Center and primary action | Existing owner and related domains |
| --- | --- | --- | --- |
| Agent Sessions | One stable source/provider/session tree, scope, sort, bounded paging and source registration | Bounded overview; native session Open remains on the tree | Sessions adapter and Host catalog; references can be filed into Collections; source registration grants no MCP access |
| Collections | Filter the loaded header page and select a collection; exact selected header stays separate | Current authorized references; direct Open; alias, archive, rebind and remove in a disclosure; existing confirmations retained | Collection metadata service; file/session/source references; native Open rechecks current availability |
| Previews | Recent bounded metadata and links to visible preview rows | Open, Save As; a saved copy can become a source or collection reference | Host preview lifecycle; Save As creates an independent verified copy |
| Material history | Current purpose and a link to its workspace | Existing history paging, Open, Save As and operation inspection | Material ledger and intake owner; browsing Sessions does not create material history |
| Import & Paste | File/folder/agent/paste context | Existing native pickers and explicit JSONL submission | Intake owner; 1 MiB UTF-8 paste limit; successful intake clears its editor |
| Query Studio | Current document | The single existing query editor and Run/Cancel path | RowQueryController; query text belongs to this document; session-only history remains bounded to ten |
| MCP Operations | Runtime/access summary and section links | Existing Host grants/revocation, observation, event filters and sanitized event detail | MCP access and in-memory diagnostics owners; observation does not grant access or start a transport |
| Reader diagnostics | Current reader purpose | Existing bounded diagnostic action | Current document lifecycle; independent of MCP observation |
| Document | The same Sessions tree when expanded | Existing reader tabs, selected physical record and Inspector | Existing reducer, query controller and native editor identity |

Wide resource workspaces use a contextual sidebar. Narrow resource layouts hide
that sidebar so it cannot cover the primary actions; center controls remain
available. Sessions retains its existing collapsible narrow pane.

## Interfaces and state

`StudioWorkspaceController` owns only active route, visited tabs and presentation
transitions. `StudioUiPort.pages` and `.contexts` compose existing projections and
callbacks. They do not introduce a resource store, native opener or query owner.
Tabs use manual activation: arrows/Home/End move focus, Enter/Space activate.
Exploring tabs does not start metadata or MCP reads.

A fresh native JSONL view or a newer accepted native activation selects Document
and closes its left pane. Explicit navigation intents retain their presentation;
Sessions entry opens the left pane again. Same-seed reconstruction restores the
saved preference, and duplicate, older or other-view activation stamps and READY
redelivery do not reset it. Persistent Studio session changes preserve its left
open preference. Ordinary workspace-tab activation and close still leave the
left owner independent. The Host observes Tab/URI activation; clicking an already
active file does not promise a new Explorer-specific event.

| Field or interface | Meaning and lifecycle |
| --- | --- |
| `studioWorkspaceRoute`, `studioWorkspaceTabs` | View-local presentation restored through getState; no authorization |
| `studioLeftPaneWidth` | Preferred width; current geometry may clamp its display without replacing the preference |
| `StudioCollectionsState.collections` | Current bounded global header page, at most 200; never append an exact selected header into this page |
| `selectedCollection` | Fresh exact header returned with selected entry reads; independent of the global page and cursor |
| `cursors`, `nextCursor` | Selected entry paging; `catalogCursors`/`catalogNextCursor` retain the global header page separately |
| `studioResourceLocations.collections` | Collection ID, metadata revision, exact cursor chain (at most eight), optional entry ID and stable row anchor/offset; selection-only browsing does not invent an entry ID |
| `studioResourceLocations.previews` | Preview ID and optional stable row anchor/offset |
| `studioImportDraft` | Own-view paste draft, at most 64 KiB UTF-8; larger accepted input remains editable and shows a reload-limit notice |
| `studioConsumedNavigationId` | Dedupe marker for one accepted intent; never a grant or reusable ticket |
| Resource HTML bootstrap | Provisional Document route/width and pending intent identity; excludes origin locators and private drafts |
| Live resource presentation | Current-target intent plus bounded origin; adopted before the one-way `STUDIO_PRESENTATION_ACK` |

The complete transport and native open sequence is owned by
[ADR-092](../decisions/092-sessions-spa-and-activitybar-lifecycle.md). Resources do
not fabricate `REVEAL_ACK`; physical session-row reveal keeps its existing path.
Private query text, import drafts, Inspector state and rendered rows never copy
from a source view to another document.

## Restoration and failure behavior

Visited resource panels retain their DOM, scroll, selection and local editor
drafts across tab switches. Hidden panels are inert. The reader and the single
Sessions tree retain their own DOM; hidden or zero-size geometry cannot become
a new reading anchor, column width or Inspector width preference.

A reconstructed Webview restores locators through its own getState, then reads
current authorized metadata when the resource tab is activated. Collection
replay follows only the saved bounded cursor chain and confirms the exact header,
revision before restoring its row offset. An own-view selection-only location
restores that collection page without selecting an entry. A native Open origin
always requires an entry ID and confirms that entry is available before selecting
it; the selection-only shape is never accepted by the cross-document wire guard.
Preview replay confirms its ID against a fresh bounded list. It never scans the
catalog for a missing position or silently substitutes the first page.

Changed revision, missing header/reference, revoked access, expired cursor or
timeout produce a status and an explicit reload/selection path. Pointer,
navigation-key or wheel input retires older pending restoration; late replies
cannot move that viewport. Each standalone projection retires earlier pending
reads of the same lane, while destination collection lookups remain independent.

Query reconstruction opens its single existing editor when Query is the saved
active route. Close returns to Document; reopening and workspace switches keep
the existing document's query draft. Import reconstruction restores only an
eligible own-view draft; it never submits it automatically.

## Validation boundary

Pure policy/contract tests, source type checks and the real React DOM fixture
cover presentation and bounded synthetic Host replies. The DOM receipt records
its exact source manifest. These checks do not establish installed VS Code
editor-tab behavior, outer-editor blank-frame duration, packaging or release
acceptance; integration owns those separate checks on its frozen candidate.
