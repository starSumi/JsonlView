---
id: "090-fixed-session-and-detail-rails"
path: "docs/decisions/090-fixed-session-and-detail-rails.md"
title: "Fixed Session and Detail Rails"
kind: "decision"
status: "accepted"
owner: "product"
tags: ["app-shell", "detail", "host", "protocol", "sessions"]
evidence: ["source:src/extension/extension.ts", "source:src/webview/App.tsx", "test:test/extension/editor-startup.test.ts", "test:test/shared/transport.test.ts", "test:test/webview/app-column-projection.test.tsx"]
revisit: "if VS Code custom editor tab identity or view-container visibility semantics change"
rollback: "remove the additive open-intent route and restore prior header controls while preserving the existing V3 drawer and NAVIGATOR_VISIBILITY contract"
---
# ADR-090: Fixed Session and Detail Rails

## Pressure and invariant

The V3 reader needs persistent access to its Sessions drawer and the most
recently selected record detail. Requiring users to reopen the legacy
Navigator or return to the table between detail rows breaks the single-reader
workflow. The opt-in Activity Bar contribution must keep its existing source
authorization and scanning boundary; opening a UI surface is not permission to
inspect agent data.

## Decision

Keep the Sessions toggle at the far left and the distinct Detail toggle at the
far right of the existing first reader-header row. The glyphs retain their
different partition geometry. The Detail toggle reflects the current drawer
state and reopens the last selected record. Its previous/next actions use the
accepted current row-page order, so a sorted page is navigated as displayed.
Pointer down outside the detail drawer closes it; the drawer and its own toggle
are excluded. The existing detail splitter sizing and narrow-screen overlay
policy remain the owner of detail width.

When the opt-in Activity Bar view becomes visible, the extension preserves the
existing `NAVIGATOR_VISIBILITY` state broadcast, identifies the active
`TabInputCustom` for `jsonlView.editor`, and sends that document a versioned
`OPEN_EMBEDDED_SESSIONS` Host broadcast. It then closes the primary sidebar.
The route never chooses a background editor or broadcasts the open intent to
other documents. If no active JsonlView custom editor exists, it closes the
sidebar and tells the user to open a JsonlView editor. If delivery fails, it
reports that separately. The opt-in view and its Enable/source-authorization
flow remain intact; the open intent performs no scan, authorization, or
session operation itself.

The additive message is accepted only as an exact version-1 Host broadcast for
the current document generation. `NAVIGATOR_VISIBILITY` remains a visibility
state and does not become an open command. Existing Sessions requests continue
through their current Host and authorization owners.

## Alternatives

Using the old visibility message as an open command would conflate state with
intent and could open drawers in every editor receiving a lifecycle update.
Broadcasting the action to all open documents would create multiple drawers
and make the target ambiguous. Keeping the icon click on the old Navigator
would preserve the extra return trip. These alternatives are rejected.

## Probe, evidence, and boundary

Focused tests cover the exact Host message shape and delivery, current-generation
Webview acceptance, routing only to the active JsonlView tab, deterministic
toggle parity, row navigation, outside-pointer closing, and header geometry.
The full candidate command receipt `v3-fixed-session-detail-rails-20261115-101205`
records its exact source-tree identity and validation results. Automated checks
do not establish that the extension is installed or rendered in the user's
active VS Code window; host reload and visual acceptance remain separate
evidence.

## Revisit and rollback

Revisit if VS Code changes custom-editor tab inputs or view-container
visibility lifecycle. Rollback can remove the additive broadcast and its
visibility listener branch while leaving the V3 drawers and read-only source
permissions intact. Restoring the prior header layout is independent of the
host route. No document bytes, source grants, or session data are modified by
this UI action.
