---
id: "092-sessions-spa-and-activitybar-lifecycle"
path: "docs/decisions/092-sessions-spa-and-activitybar-lifecycle.md"
title: "Sessions SPA and Activity Bar Lifecycle"
kind: "decision"
status: "accepted"
owner: "product"
tags: ["sessions", "webview", "host-lifecycle", "authorization", "compatibility"]
evidence: ["source:package.json", "source:config/release-targets.json", "source:src/extension/extension.ts", "source:src/extension/views/sessions-workbench-provider.ts", "source:src/experimental/session-navigator/embedded-sessions.ts", "source:src/experimental/session-navigator/session-navigator-service.ts", "source:src/shared/contracts/studio-sessions.ts", "test:test/experimental/embedded-sessions.test.ts", "test:test/experimental/session-navigator-lifecycle.test.ts", "test:test/experimental/session-navigator-manifest.test.ts", "test:test/extension/views/sessions-workbench-provider.test.ts", "test:test/extension/editor-startup.test.ts"]
revisit: "when VS Code changes custom-editor tab identity or view visibility lifecycle, or Host acceptance shows the route or consumer lifecycle is ambiguous"
rollback: "revert the direct-entry amendment explicitly if needed, preserving command IDs, source grants, settings, metadata and the read-only catalog owner"
---
# ADR-092: Sessions SPA and Activity Bar Lifecycle

> [ADR-093](093-persistent-studio-reader-attachments.md) supersedes this record's
> concrete-session reader routing, Sessions-only workbench and reader/context
> lifetime decisions, including the amendments below within that scope. They
> remain decision history. Active-editor Sessions navigation and its fallback,
> shared Navigator ownership, independent grants, command compatibility and
> direct native JSONL identity continue to apply.

> The direct SPA entry amendment below supersedes this record's Activity Bar
> container, native launcher and visibility-triggered routing decisions. Those
> sections remain as decision history. The active-editor route, standalone
> singleton and shared business-service contracts continue to apply.

## Pressure and invariants

Agent Sessions belongs in the V3 left-center-right SPA. The old native Session
Navigator provided useful source grouping, nested navigation, loading and retry
states, and direct session opening. Its business surface is replaced by the
V3.1 Sessions SPA left rail. The Activity Bar entry remains as a host-owned
route launcher to preserve placement and launcher command compatibility; it is not a
second source/session browser.

Opening a surface is not authorization and is not a request to scan provider
storage. The headless `SessionNavigatorService` is the sole owner of source
authorization, catalog, scans, refresh flights, and polling. Both embedded and
standalone Webviews use the existing `EmbeddedSessions` request contract and
the same direct-open path. A session click continues to open that session in
JsonlView; a metadata or diagnostic view does not replace that action.

## Decision

**D-01: Route to the active JsonlView SPA or one standalone Sessions workbench.**
On an Activity Bar visibility transition to visible, inspect the active tab
input. Reuse its SPA and open the Sessions drawer only when the input is a
`TabInputCustom` whose `viewType` is exactly `jsonlView.editor`, and its resolved
document still owns a live Webview. Do not choose a background JsonlView tab.
For every other active-tab state, reveal or create one standalone Sessions
`WebviewPanel`. Repeated requests reveal the existing panel instead of creating
another one.

The standalone panel is a Sessions-only workbench, not a synthetic JSONL
document. It must not manufacture a JSONL URI, claim `jsonlView.editor`, send
the document `READY`/`GET_ROWS` lifecycle, or route through `DocumentController`.
Its React entry renders the shared Sessions experience without initializing a
reader or inventing document rows. The native Activity Bar launch path and an
explicit open command call the same route coordinator.

When the Activity Bar route creates the standalone panel, it must not
programmatically close the sidebar as part of that launch. Doing so can itself
produce the hidden transition that retires the just-created Activity Bar
activation. The panel and sidebar visibility lifecycles remain explicit and
separate.

**D-02: Keep one catalog and authorization owner.** Embedded and standalone
Sessions SPAs use one headless Navigator owner and one `EmbeddedSessions`
instance. The owner supplies source/session pages, collection metadata,
authorization, retry state, and direct-open callbacks; it does not create a
native `TreeView`. Authorized sources appear in the SPA's left rail.
The former D-02 rule that unapproved sources have no placeholder rows is
superseded by the compact-tree consent amendment below. Known provider choices
and already-supplied consent candidates have actionable, honestly labelled
placeholders in the left rail. Opening the launcher or SPA may project already
available authorized metadata, but does not initiate a provider scan or refresh
by itself.

**D-03: Make the consent transition explicit and ordered.** The primary
unauthorized-source action is **Connect and browse sessions**. It represents
the user's explicit request to authorize the selected source and browse its
history. The Host must perform and read back each step in order:

1. Grant only the selected source and confirm it is present in effective
   settings.
2. Enable `jsonlView.sessionNavigator.enabled` and confirm the effective value
   is `true`.
3. Refresh the selected source through the existing Navigator owner, then
   render the returned source/session tree.

If source-grant or enablement write/readback fails or is cancelled, do not
refresh or start a catalog scan. Report which step did not complete. If source
authorization succeeded but enablement did not, the source grant remains an
explicitly revocable setting; do not silently compensate by revoking it.
Already-authorized sources while the feature is disabled show a separate
**Enable Sessions** action. It does not scan until that explicit enablement is
confirmed. A later explicit refresh or enabled Navigator lifecycle may use the
existing scan policy; merely opening or revealing the SPA may not.

**D-04: Give each standalone panel generation its own consumer identity.** On
creation, the Host allocates an opaque, unique `viewId` for that panel
generation and attaches it to `EmbeddedSessions`. Panel focus and visibility
updates set that consumer's active and visible state. A consumer may declare
attention only while both are true. Panel disposal detaches that exact `viewId`;
the Host clears the singleton reference only if the disposed panel is still the
current instance. Every async continuation rechecks panel identity, consumer
identity, request revision, scope, and source generation before publishing or
opening. A recreated panel never inherits a prior generation's attention or
late result. The existing active JsonlView document keeps its own document
generation and embedded consumer lifecycle.

When the Activity Bar view becomes hidden, retire any pending Activity Bar
route activation and do not auto-open a Sessions surface in response to the
hidden state. The standalone panel remains open in the editor area across
Activity Bar switches. Its own WebviewPanel active/visible events control the
consumer attention, and only panel disposal detaches it. Activity Bar routing
and standalone panel lifetime are separate lifecycle events.

**D-05: Preserve update identity.** Keep the existing extension identity,
`jsonlViewSessionNavigator` container ID, `jsonlView.sessionNavigator` view ID,
and the two Sessions launcher command IDs. The former `jsonlView.sourceDrop`
view and native business command IDs are retired, as detailed below.
Do not reset the surviving view placement, enabled settings, collection
metadata, or source grants as part of the upgrade. A parallel development
install using the same extension identity is not a supported way to run two
versions.

**D-06: Make the Activity Bar view a route launcher.** The contributed
`jsonlView.sessionNavigator` view is a small Webview launcher with no catalog,
source rows, collection rows, or session data. Its explicit Open Sessions
action invokes the same route coordinator as the command palette and direct
JSONL entrypoint. Activity Bar visibility is a state transition used for route
coordination; it is not a click event and must not be treated as one. Hiding
the launcher does not close an already-open standalone workbench. All browsing,
sorting, source actions, collection CRUD/reference actions, authorization
consent, and direct session opening live in the SPA left rail.

## Upgrade and command compatibility

The table and retired-ID mapping in this section preserve the initial decision.
The later [navigation compatibility amendment](#navigation-compatibility-superseding-amendment)
supersedes the removal of exactly 17 entry IDs. The remaining retirement and
storage boundaries still apply.

| Previous surface | V3.1 behavior | User impact |
| --- | --- | --- |
| Container `jsonlViewSessionNavigator`, view `jsonlView.sessionNavigator` | Same identifiers, now a data-free Webview launcher | Existing placement belongs to the surviving launcher; business rows move to the SPA. |
| `jsonlView.sessionNavigator.open`, `jsonlView.sessionNavigator.openSessionsWorkbench` | Retained; both route to the active JsonlView SPA or standalone fallback | Existing keybindings to these launcher IDs continue to open Agent Sessions. |
| `jsonlView.sessionNavigator.mcpCapability` | Retained explicit capability inspection | Does not grant content access or expose a session tree. |
| `jsonlView.sourceDrop`, old preview/source/Collections views | No longer contributed or registered | Old view placement cannot recreate those retired business views. Open Agent Sessions from the launcher. |
| Other `jsonlView.sessionNavigator.*` and `jsonlView.previews.*` business commands | Removed from command registration and menus | Custom keybindings, command URIs and automation using them require migration; there is no argument-compatible forwarding shim. Use a retained launcher, then the SPA action. |
| Source grants, enabled/sort settings, collection database and pending recovery | Existing storage retained | UI migration does not reset permission, rename collections, rewrite source bytes or discard pending work. |

Invoking a retired ID with a custom keybinding or `executeCommand` produces
command-not-found. Rebind the key to `jsonlView.sessionNavigator.open` or
`jsonlView.sessionNavigator.openSessionsWorkbench`, then use its SPA controls.
The default Command Palette and native context menus no longer contribute
these business entries. The complete retired-ID mapping is:

| Retired command ID | Current SPA entry or configuration route |
| --- | --- |
| `jsonlView.sessionNavigator.collections.create` | Agent Sessions > Collections > Create collection |
| `jsonlView.sessionNavigator.collections.rename` | Collections > selected collection > Rename |
| `jsonlView.sessionNavigator.collections.delete` | Collections > selected collection > Delete and confirm |
| `jsonlView.sessionNavigator.collections.fileInto` | Source/session actions > Add to Collection > choose destination |
| `jsonlView.sessionNavigator.collections.addReference` | Collections > Add existing reference > choose authorized reference |
| `jsonlView.sessionNavigator.collections.unfile` | Collection reference > Remove and confirm |
| `jsonlView.sessionNavigator.collections.open` | Collection reference primary click |
| `jsonlView.sessionNavigator.collections.alias` | Collection reference > Alias > Save alias |
| `jsonlView.sessionNavigator.collections.archive` | Collection reference > Archive |
| `jsonlView.sessionNavigator.collections.restore` | Collection reference > Restore |
| `jsonlView.sessionNavigator.collections.rebind` | Collection reference > Rebind > choose and confirm |
| `jsonlView.sessionNavigator.collections.refresh` | Collections > Refresh / Retry |
| `jsonlView.sessionNavigator.openImportCanvas` | Left rail > Import and Paste or Agent Sessions source actions |
| `jsonlView.sessionNavigator.enable` | Agent Sessions > Enable Sessions |
| `jsonlView.sessionNavigator.disable` | VS Code setting `jsonlView.sessionNavigator.enabled = false` |
| `jsonlView.sessionNavigator.settings` | VS Code Settings > `jsonlView.sessionNavigator.*` |
| `jsonlView.sessionNavigator.addSource` | Agent Sessions > source entry actions |
| `jsonlView.sessionNavigator.authorizeAgent` | Agent Sessions > provider selection > Connect and consent |
| `jsonlView.sessionNavigator.source.files` | Agent Sessions > Files |
| `jsonlView.sessionNavigator.source.folder` | Agent Sessions > Folder |
| `jsonlView.sessionNavigator.source.paste` | Agent Sessions > Paste JSONL text |
| `jsonlView.sessionNavigator.source.authorizeDetected` | Agent Sessions > explicit provider selection and consent |
| `jsonlView.sessionNavigator.sort` | Agent Sessions > Sort sessions selector |
| `jsonlView.sessionNavigator.sortActivity` | Sort sessions > Recent activity |
| `jsonlView.sessionNavigator.sortCreated` | Sort sessions > Created |
| `jsonlView.sessionNavigator.sortTitle` | Sort sessions > Title |
| `jsonlView.sessionNavigator.removeSource` | Selected source > Remove source |
| `jsonlView.sessionNavigator.loadMore` | Selected source > Load more / page controls |
| `jsonlView.sessionNavigator.refresh` | Agent Sessions > Refresh |
| `jsonlView.sessionNavigator.addSourceFromClipboard` | Agent Sessions > paste textarea; clipboard access is a user paste |
| `jsonlView.sessionNavigator.openEntity` | Session primary click |
| `jsonlView.sessionNavigator.openEntityWith` | Session actions > Open with |
| `jsonlView.sessionNavigator.revealInFileExplorer` | Source/session actions > Reveal |
| `jsonlView.sessionNavigator.openInIntegratedTerminal` | Source/session actions > Terminal |
| `jsonlView.sessionNavigator.copyPath` | Source/session actions > Copy path |
| `jsonlView.sessionNavigator.copyRelativePath` | Source/session actions > Copy relative path |
| `jsonlView.sessionNavigator.openTimeline` | Session actions > Timeline |
| `jsonlView.sessionNavigator.copySessionId` | Session actions > Copy ID |
| `jsonlView.previews.open` | Agent Sessions > Recent Previews > Open temporary preview |
| `jsonlView.previews.saveAs` | Recent Previews > Save As |
| `jsonlView.previews.openSavedCopy` | Recent Previews > Open saved copy |

Host file dialogs remain adapters for explicit SPA actions. An old
`jsonlView.sourceDrop` layout reference may remain in VS Code's layout storage,
but this release has no handler or view to activate from it. The exact upgrade
readback of such stored layout references still requires an installed Host.

Updating one installed extension identity replaces its prior version. Installing
both registry identities can activate two separate extensions with overlapping
command names; this release does not coordinate them. Use one registry build
per VS Code installation. A previous version left active in another window
keeps its old code until that window reloads. Installed-Host acceptance must
record the enabled identity, exact artifact and reloaded window; source tests
do not prove an older process has stopped.

## Activity Bar event boundary

VS Code's `WebviewView.onDidChangeVisibility` reports a visibility state change;
it is not an event for every Activity Bar icon press. There is no extension API
contract here that lets JsonlView promise a callback for clicking an already
visible container icon. The coordinator reacts to a transition to visible and
uses the shared route above. A hidden transition retires that activation and
does not reopen it. Product copy and acceptance tests must not describe the
Activity Bar icon as a guaranteed click-to-toggle command. The explicit
JsonlView command remains available when the user needs an unambiguous open
action.

This boundary follows the documented
[`WebviewView.onDidChangeVisibility`](https://code.visualstudio.com/api/references/vscode-api#WebviewView)
state event and the Webview API's documented
[panel lifecycle](https://code.visualstudio.com/api/extension-guides/webview#page-visibility).
The singleton pattern reveals an existing panel, clears its reference on
`onDidDispose`, and updates consumer state through `onDidChangeViewState`.

## Alternatives

Requiring users to open a JSONL document first leaves the Activity Bar empty
for the common no-editor case. Creating a fake JSONL custom editor misstates
document identity and runs reader lifecycle without a source document. Giving
the SPA and standalone panel separate catalog or authorization services would
duplicate scans and create inconsistent permission state. Treating
`onDidChangeVisibility(false)` as an open request would prevent the user from
closing the Activity Bar surface. These alternatives are rejected.

## Probe, evidence, and boundary

The implementation routes the Activity Bar transition through an exact active
`jsonlView.editor` document when available and otherwise creates or reveals one
standalone Sessions workbench. The standalone panel has its own protocol,
consumer identity, and generation checks; it does not claim a JSONL URI or use
the document `READY`/`GET_ROWS` lifecycle. Both hosts delegate to the single
headless Navigator owner. Source-level tests cover direct session opening,
explicit Connect ordering, source refresh, metadata-only handling, singleton
panel reuse, hidden-panel behavior, disposal, and stale-result suppression.

This evidence is limited to source and automated tests. It does not prove the
installed VS Code Host route, rendered authorized source/session rows, panel
remount behavior, or direct opening of a real local session. The required
acceptance receipt must pin the candidate revision and artifact and separately
record route selection, SPA source/session rendering, direct session open,
source refresh, panel remount, and visibility behavior. Automated tests cannot
substitute for installed-Host readback.

## Revisit and rollback

Revisit after VS Code changes `TabInputCustom`, Activity Bar visibility, or
Webview panel lifecycle semantics, or when isolated Host acceptance shows that
the visible/hidden route cannot be distinguished reliably. Revisit the consent
sequence if settings readback cannot establish that both source authorization
and Navigator enablement succeeded before refresh.

Rollback removes the standalone panel controller and React entry while keeping
the route launcher and headless catalog owner. Preserve surviving launcher IDs
and commands, source grants, collection metadata, and enablement; rollback must not
erase them or restore a second native business tree. No JSONL source or
provider-owned session file is modified by these UI actions.

A binary rollback restores the exact previous candidate and its matching
contribution manifest; it does not recreate old business command aliases in
the SPA candidate. Preserve source settings and metadata, and record the
restored artifact and reloaded Host before claiming rollback acceptance.

## V3.1 superseding amendment

### Compact-tree consent amendment (2026-11-17)

The selected interaction is a compact provider/source/session disclosure tree
in the SPA left menu, shared by embedded and standalone Sessions. This current
user decision explicitly supersedes D-02's previous **no placeholder rows**
statement. Known supported provider choices reuse the existing UI choices;
they are labelled **Not authorized** and **Availability not checked**, rather
than claiming a provider home was found. Supplied pending-consent metadata is
shown as **Awaiting authorization**, never as an authorized registration.
Configured authorized sources replace that provider's generic placeholder;
connecting further sources remains an explicit secondary action.

Available authorized source/session rows project immediately, including an
all-sources page, without another Connect. Provider and source disclosure state
is local presentation only and cannot grant access or start a provider scan.
An explicit source expansion with no available rows may select a bounded page
through the existing request owner. The tree does not retain a second catalog
or pretend the current bounded page contains every session. Paging, nested
session browsing, refresh/load-more, disabled, unscanned, loading, empty and
error/retry states retain the existing contract and attention policy.
Unsupported or unavailable-provider and absent-source messages remain Host
status, not inferred authorization states. No candidate discovery, home scan,
implicit grant, new permission store or runtime harness dependency is added.

Session primary activation opens JsonlView directly. Source/session menus,
collection filing, source removal, snapshot details and child-session browsing
remain secondary to those compact rows. The provider disclosures use native
keyboard behavior; source disclosures are labelled buttons with expanded state
and a controlled region. Compact tree styling belongs to the shared drawer
stylesheet, rather than a copied standalone variant.

This amendment supersedes the native-tree portions of D-02 and D-05 for the
V3.1 implementation. The Sessions SPA is the sole Navigator business surface:
its left rail owns source/session browsing, sorting, source actions,
source consent, collection CRUD/reference actions, recovery and
direct session opening. A single headless Navigator owner continues to own
catalog, authorization, generation and scan policy; it must not register a
native `TreeView` or expose business rows through `view/item/context`.

The contributed `jsonlView.sessionNavigator` Activity Bar view is a minimal
Webview route launcher. It carries no catalog, source, collection or session
data and resolving it does not scan. Its explicit **Open Sessions** action and
the existing `jsonlView.sessionNavigator.openSessionsWorkbench` command invoke
the same route coordinator. Activity Bar visibility is a state transition,
not a guaranteed icon-click event. A hidden launcher retires only its pending
route activation; it does not close an existing standalone workbench. The
former `jsonlView.sourceDrop` id is retired and is not contributed or registered.

The rollback target is the route launcher plus the headless owner, with source
grants, enablement, collection metadata and surviving launcher identifiers preserved. A
rollback must not restore a second native business tree or delete provider
files.

### Shared left-pane resize amendment (2026-11-17)

Embedded Studio and standalone Sessions share one presentation-width hook and
the existing detail-splitter interaction owner. The left edge grows toward the
right; the existing right-detail direction remains the default. Drag ownership
ends on pointerup, pointercancel, exact lost capture, route change, collapse,
Escape or unmount. The focusable vertical separator exposes current bounds and
width, supports horizontal arrows, Shift steps, Home and End, and consumes a
resize Escape before pane-close handling. Resizing cannot dispatch a source,
authorization, intake, query or session-open action.

The initial preferred width is 272 pixels. Container and visible right-detail
measurements clamp the effective width while retaining the preferred width for
restoration when room returns. Normal layouts reserve center space; narrow
containers retain the existing overlay mode and reduce the left minimum below
220 pixels only when necessary to fit the rail and right pane. Embedded modal
detail remains an overlay rather than a second grid reservation. Layout reacts
to the host region, not only the browser viewport.

The optional studioLeftPaneWidth value uses each Webview's existing getState /
setState port. It survives route changes, collapse and reload when that view's
state is retained. It is not a global setting or a cross-window preference,
and a newly created panel with no retained state starts at the default. Other
view-state writers retain only the width alongside their own current snapshot,
so removed optional query fields are not restored accidentally. Source and
catalog ownership remain unchanged.

Focused lifecycle tests and browser checks cover continuous resize, keyboard
bounds, cancellation, container changes, both side panes and retained view
state. Browser reload coverage uses a synthetic state port; native VS Code
state retention and physical pointer-capture loss require separate Host
acceptance. Rollback reverts this amendment and its UI implementation; any
retained optional width field is harmless to the previous reader and no source
grant, catalog, collection or provider file is migrated.

## Navigation compatibility superseding amendment

**D-07: Retain exactly 17 deprecated entry IDs as navigation-only adapters.**
This amendment supersedes the initial removal of the IDs below and the
corresponding command-ID portion of D-05. It leaves the initial decision above
as historical context. The native business views, native menus and stale-data
handlers stay retired.

Every adapter calls the existing Sessions route coordinator with no arguments:
reuse only the exact active JsonlView custom editor's live SPA, otherwise
open/reveal the singleton standalone Sessions workbench. The original two open
commands keep their current policy. Repeated compatibility calls do not create
a second standalone workbench; hiding the Activity Bar does not dispose it,
and user close retires its generation.

The shared embedded/standalone route currently selects Agent Sessions only.
It has no common Collections or Import subroute. All 17 adapters therefore
open Agent Sessions, where the current controls remain discoverable. In
particular, `openImportCanvas` does not immediately select Import, and
`collections.create` does not select or create a collection. Adding cross-plane
route messages solely for deprecated commands would create an unnecessary new
contract; revisit only if current product navigation needs that capability.

| Deprecated command ID | Explicit action after navigation |
| --- | --- |
| `jsonlView.sessionNavigator.collections.create` | Collections > Create collection |
| `jsonlView.sessionNavigator.collections.refresh` | Collections > Refresh / Retry |
| `jsonlView.sessionNavigator.openImportCanvas` | Left rail > Import |
| `jsonlView.sessionNavigator.enable` | Enable Sessions |
| `jsonlView.sessionNavigator.settings` | Current source controls, or VS Code Settings > `jsonlView.sessionNavigator.*` |
| `jsonlView.sessionNavigator.addSource` | Add source |
| `jsonlView.sessionNavigator.authorizeAgent` | Provider selection > Connect and consent |
| `jsonlView.sessionNavigator.source.files` | Files |
| `jsonlView.sessionNavigator.source.folder` | Folder |
| `jsonlView.sessionNavigator.source.paste` | Paste JSONL text |
| `jsonlView.sessionNavigator.source.authorizeDetected` | Select the current provider > Connect and consent |
| `jsonlView.sessionNavigator.sort` | Sort sessions selector |
| `jsonlView.sessionNavigator.refresh` | Refresh |
| `jsonlView.sessionNavigator.sortActivity` | Sort sessions > Recent activity |
| `jsonlView.sessionNavigator.sortCreated` | Sort sessions > Created |
| `jsonlView.sessionNavigator.sortTitle` | Sort sessions > Title |
| `jsonlView.sessionNavigator.addSourceFromClipboard` | Paste JSONL text; paste explicitly |

These are command-identity adapters, not semantic compatibility for the old
actions. They do not inspect or forward native nodes, paths, URIs, grants,
credentials, provider values or any other legacy arguments. Calling an adapter
never enables the Navigator, authorizes a source, scans or refreshes provider
storage, changes sorting, reads the clipboard, opens a picker or creates a
collection. Navigation may project already-authorized cached metadata through
the existing owner; it grants no additional access.

The manifest contributes these IDs so old keybindings and explicit
`executeCommand` calls can activate the extension. Their titles identify
deprecated Sessions navigation and `menus.commandPalette` hides them with
`when: false`; native business menus are not restored. This uses VS Code's
standard [command contributions and palette visibility](https://code.visualstudio.com/api/extension-guides/command)
and [implicit contributed-command activation](https://code.visualstudio.com/api/references/activation-events#oncommand).
No second business service, dispatch bus or authorization owner is added.

`jsonlView.sessionNavigator.disable` and all 23 stale-data business IDs in the
historical mapping remain unregistered and uncontributed. Their keybindings
and automation must migrate to a retained Sessions entry, followed by a fresh
live source/session/collection selection and explicit SPA action. To disable,
set `jsonlView.sessionNavigator.enabled` to `false` in VS Code Settings. Old
nodes, grants and revisions cannot be replayed through compatibility commands.

Keep the extension/container/view IDs, source grants, enablement/sort settings,
collection database and pending recovery unchanged. Same-ID upgrade requires
an installed-artifact readback and window reload. A different publisher or
extension identity with overlapping protected contributions remains a separate
Host acceptance case; never auto-uninstall another extension to resolve it.

Validation covers the exact contributed/registered/hidden set, every alias with
hostile and stale arguments, no clipboard/picker/settings/service actions,
embedded delivery failure, singleton retention and close/reopen generations.
These source and synthetic Host-adapter checks do not prove installed
keybindings, active reload or rendered SPA behavior. Installed acceptance must
exercise the exact final candidate separately.

Rollback removes only the 17 adapter registrations and their manifest entries,
and supersedes this amendment explicitly. Keep the original open commands,
headless owner, retained identities, settings, grants, database and recovery;
do not restore native business trees or replay prior actions.

## Direct SPA entry amendment

The native launcher is itself an extra sidebar surface, even without business
data. Sessions entries must open the editor-area SPA directly and expand its
own Agent Sessions left pane. The Extension Host owns this entry migration;
the headless catalog and SPA data contracts are unchanged.

Remove the `jsonlViewSessionNavigator` container, `jsonlView.sessionNavigator`
view, launcher provider and its visibility-triggered route. The extension no
longer contributes an Agent Sessions Activity Bar icon. Do not intercept a
generated workbench command or open the sidebar and then hide it. The two
public open commands and seventeen deprecated navigation-only IDs call the
same direct SPA coordinator. The existing
`jsonlView.sessionNavigator.openSessionsWorkbench` command also appears as a
JsonlView editor-title action with a list-tree icon. The command palette remains
the entry when no JsonlView editor is active.

VS Code's [view-container contribution contract](https://code.visualstudio.com/api/references/contribution-points#contributes.viewsContainers)
defines an identifier, title and icon for a native container; it has no
command-only Activity Bar entry. The [UX overview](https://code.visualstudio.com/api/ux-guidelines/overview)
couples Activity Bar containers to the Primary Sidebar, and the
[view guidelines](https://code.visualstudio.com/api/ux-guidelines/views)
advise against using one to open an editor Webview. The accepted alternative
uses supported command and editor-title menu contributions. Revisit if the
public extension API offers a command-only Activity Bar entry that does not
open a native surface.

Direct commands inspect the exact active `jsonlView.editor` tab and reuse its
live SPA. Other active editors and no-editor states open or reveal the same
standalone Sessions panel. Delivery failure to an active JsonlView editor does
not create a second workbench. Direct JSONL opens retain `vscode.openWith` and
do not route through, focus, toggle or close a native Sessions sidebar.
Standalone WebviewPanel visibility owns attention, and disposal owns detach;
native sidebar visibility has no route or consumer ownership.

The container/view contribution identities are retired; existing placement
cannot recreate them. Retain the extension identity, both public command IDs,
the seventeen compatibility command IDs, enablement/sort/source settings,
source grants, collection metadata and recovery. Deprecated commands still
ignore all arguments and perform navigation only. Retired stale-data mutators
and disable remain retired.

Focused validation covers absent native contributions/provider, discoverable
direct editor-title action, all nineteen command registrations, hostile legacy
arguments, exact active-editor routing, delivery failure, singleton reuse,
close/reopen and no source grants/scans/clipboard/pickers/settings side effects.
These source and synthetic Host-adapter checks do not prove installed title
button behavior, actual sidebar retention or rendered SPA state. The revised
candidate requires separate installed Host acceptance.

Rollback reverts this amendment's source/manifest change as one candidate and
explicitly supersedes the decision. Preserve settings, grants, metadata and
recovery. Restoring a native launcher requires renewed interaction acceptance;
do not silently recreate it during a same-ID upgrade.

## Navigation presentation amendment

Opening a real session retains `vscode.openWith` and the target document URI.
The existing bounded, expiring `RevealIntentRegistry` ticket additionally
carries the Sessions section, preferred left width and a Host-derived display
scope (provider, selected source locator and sort). The open request may supply
bounded width and the UI locators defined in the continuity amendment below.
The Host derives the selected identity and validates its catalog generation.
A locator is not a grant: the destination
requests fresh attention and bounded pages through current Host authorization.
No rows, labels, query, record detail or document generation are copied into
presentation state. Plain direct file opens have no such intent.

The target panel's controller applies presentation with the same document
identity as its subsequent physical reveal. A hidden target retains its pending
ticket until it is active, visible and has completed the current READY cycle.
Hiding retires old READY completions. Expired, cleared, revoked or superseded
tickets cannot restore presentation after a late READY. Delivery is panel-local,
never a document-wide shell broadcast or an application-wide Memento write.
A rejected presentation post settles `no-view` without a physical reveal, so
the open cannot report a successful handoff after losing its shell intent.

Each Webview persists its drawer and preferred left width with `getState` and
`setState`, including idle and pagehide flushes. These are the supported
[VS Code Webview persistence APIs](https://code.visualstudio.com/api/extension-guides/webview#persistence);
hidden content may be destroyed while its per-panel state remains. The existing
document persistence owner keeps query and Inspector preferences separate.
The standalone workbench additionally preserves its own metadata pane visibility;
this is distinct from each document's Inspector state. Session tree branch
expansion remains local to the mounted tree; navigation does not remount it.
An external navigation revision applies width to a mounted pane and retires its
old gesture; local pointer movement does not advance that revision. Container
clamping preserves the preference and the existing non-modal Inspector policy.

Validation covers embedded and standalone open producers, bounded payloads,
new and hidden existing editor hydration, panel isolation, late READY,
expiration, revocation, failed-open cleanup, supersession, per-view persistence
and continuous pointer movement. This is source and synthetic adapter evidence;
installed host rendering remains a separate acceptance gate. Revisit on a real
Host failure involving hidden-content reconstruction or target-panel selection.
Rollback reverts this amendment and its implementation together, preserving
source grants, catalog metadata and all document contents.

## First Sessions shell amendment

A direct session open is prepared for one target before its Webview mounts.
New HTML and a hidden panel's stored HTML can carry the current reveal ticket's
display scope and preferred width, bound to the target snapshot, intent ID and
original expiration. The hidden update is queued before `vscode.openWith`.
Visible panels, including inactive panes, keep their existing contexts and
receive the live presentation through the current READY controller.

With context retention disabled, VS Code recreates released hidden Webviews
using their stored HTML and per-panel state. The seed initializes Sessions with
the intended geometry while query results and catalog rows hydrate. The
target's saved query, filters and Inspector preferences remain its own.
Record references and rows follow the existing document generation rules.
There is no change to the outer VS Code iframe lifecycle.

The Host validates before preparing HTML and again before live delivery and
physical reveal. Hidden seeds are cleared on retirement or invalidation.
The Webview refuses expired, mismatched or previously consumed seeds. The first
shell is provisional until the current READY delivery matches its ticket and
snapshot within the original expiration. Confirmation saves the current drawer,
preferred width and consumed ID while retaining the catalog and any newer user
changes. A newer Host ticket for the current snapshot applies and saves its own
presentation, and late confirmation of the retired seed is ignored. While the
shell remains provisional, idle and pagehide writes preserve the target's prior
saved layout and consumed ID. Ordinary reconstruction restores the saved
preferences when the Host has cleared the seed.
The startup seed contains display data. All catalog requests and the reveal
result retain their existing Host authorization and acknowledgement rules.
An already activating iframe can still display the provisional shell after
retirement. The unconfirmed layout stays local to that instance.

Catalog availability remains unknown until the current Host page settles.
Projection invalidation clears existing source and session labels immediately.
Verification covers initial shell ordering before READY replies, visible panel
reuse, target state isolation, expired and superseded tickets, delayed catalog
pages, and revocation during activation before the App mounts. Installed Host painting and iframe swaps require a
separate observation. Revert this amendment with the implementation to recover
the prior delivery order.

## Session tree continuity amendment

Opening a session captures its UI position in the activation event, through the
same route for pointer and keyboard activation. The bounded display hint contains
at most eight existing page cursors, 32 branch disclosure choices, an optional
parent locator, and a stable visible-row anchor with an offset of at most 16,384
pixels. Source/provider filters and sort retain the current request scope.
The Host checks the selected catalog entity, generation and parent before
attaching its selected identity to the existing one-shot reveal ticket.

The HTML seed carries only a pending-tree flag alongside the provisional shell.
It contains no cursor, tree row, label or cached catalog. The current Host
controller delivers the page and viewport hints after its ordinary READY and
authorization checks. The target requests that exact bounded page using its
current attention owner. It restores the anchor and disclosures only after a
reply at the expected source generation and sort contains the selected row.
There is no scan for a missing row and no transfer of source permission.

While waiting, the tree uses a neutral loading surface. The first actual tree
frame restores the anchor in a layout effect. Logical current-session selection
is separate from roving keyboard focus; neither restoration nor programmatic
Sessions navigation focuses the pane's Close button or steals reader focus.
The Sessions pane retains its own mounted tree across close/reopen and route
switches. Closing or switching it still retires its active attention.

Explicit viewport input cancels pending anchor restoration and its deadline,
while its authorized page request may finish normally. Scope or page changes,
document identity replacement, superseding tickets and stale/refused responses
retire the corresponding restore state. A missing confirmation releases the
pending display at the seed's original expiry. A confirmed page has a five-second
UI wait budget; after that it may populate the current page but cannot apply a
late anchor. These hints remain within the target Webview lifecycle and are not
written to an application-wide store.

Focused verification includes a later Codex catalog page through the actual
keyset store, click and Enter activation, expired/refused and changed-generation
pages, local input before a delayed reply, pane switches and reader-focus
isolation. DOM evidence proves the first real tree frame and its settled anchor.
It does not establish continuity of an outer VS Code iframe or explain a
whole-editor blank interval. Installed Host capture remains a separate check.
Rollback reverts this amendment and the bounded handoff together.

### Amendment: independent Sessions projection requests (2026-11-18)

An invalidation can request the current Sessions page, Collections, destination
choices and previews together. Routing those independent reads through one
latest-only action channel cancels earlier readers without a reply. Their UI
owners can then keep the refresh latch occupied after a later invalidation
clears the catalog. The same collision can cancel an explicit action or dialog.

The Webview owns separate Collections, destination and preview read lanes. A
new read retires only the previous request for that projection. Attention,
source identity replacement and unmount cancel every read lane and remove its
UI ownership. Current replies still require the existing request, revision,
projection epoch and source identity checks.

The DocumentController registers Collections and preview reads independently
by request ID. The two collection projections may have identical wire payloads;
their UI target is local request metadata, not a new wire field or source grant.
Explicit actions and native dialogs retain their existing latest-only owner.
Serializing all metadata behind that owner or sharing one latest-only read
channel would preserve the same unwanted coupling, so neither is adopted.

Focused regressions compose the real protocol client, DocumentController and
CancellationRegistry, including overlapping reads, a pending native action,
repeated invalidation, same-target replacement, attention/unmount cancellation
and late replies. This establishes the scheduling correction; installed real
source behavior remains a separate qualification step. Revisit this policy
when adding another projection owner. Rollback reverts this amendment and the
projection lane/admission change together.

## Resource-origin presentation amendment (2026-11-18)

This amendment extends the prior Sessions-only presentation scope. It preserves
the existing Sessions row reveal and its rendered-row acknowledgement. A native
editor opened from Collections or Recent Previews starts in Document and may
retain the resource position to use when the user returns to that resource tab.
It never automatically opens Collections or Previews as a delivery side effect.

The optional `presentation` on `collection-open`, `preview-open` and
`preview-save-as` contains `leftPaneWidth` and a strict `origin` union:

| Origin | Required locators | Bounds |
| --- | --- | --- |
| Collections | `route`, `collectionId`, `entryId`, `metadataRevision`, `cursors` | IDs 1–256 characters, revision 1–64, 1–8 cursors; first is null, later cursors are nonempty strings up to 2,048 characters |
| Previews | `route`, `previewId` | Existing session-only preview UUID |
| Optional anchor | `id`, `offset` | ID 1–256 characters; finite offset with absolute value at most 16,384 pixels |

Exact-key guards reject rows, labels, paths, grants, drafts, document/query state,
unknown routes and extra fields. Selected IDs must equal the admitted open
request. The Host resolves those identities again, validates the selected
collection metadata revision and bounded entry page, and canonicalizes the IDs
from its resolved entry or preview. Stale metadata or cursors never cause a
silent first-page fallback or an unbounded search. A selected collection read
returns its current exact header in the existing collections array, using a
parameterized ID lookup rather than enumerating global collection pages.

The existing reveal registry distinguishes `session-reveal` from
`presentation-only` entries and results. A Collection session keeps its real
source/native identity, physical row ordinal and rendered-row acknowledgement.
A Collection file or Preview target has a presentation-only ticket with no
source ID, catalog generation, native ID or row ordinal. Collection folders keep
their existing Explorer action and create no target editor or ticket.

Each existing native Open owner retains URI validation and dispatch. It queues
presentation immediately before its own `vscode.openWith`, after resolving the
actual target. Temporary previews first pass the owned-file read check. Save As
queues only after the destination write succeeds; a failed or cancelled write
creates no ticket. Saved-copy opens use the currently owned saved URI. Native
Open failure or an untaken ticket clears only that exact handoff.

The five-second TTL, target URI binding, current grant callback, supersession
and teardown belong to the existing registry. A target-local HTML seed is a
separate exact-key resource type: intent/expiration/document/generation/epoch,
`presentation: { section: 'document', leftPaneWidth }` and
`resourcePending: true`. It rejects origin locators, cursors, IDs and tree data.
The seed is provisional and cannot authorize replay. Its pending display ends
on matching live confirmation or the original expiry.

The current active READY target receives the live v1
`OPEN_EMBEDDED_SESSIONS` envelope with the Document/origin presentation and
intent ID. After validating and adopting that locator, the Webview sends
`STUDIO_PRESENTATION_ACK` with exactly `{ intentId }`, using its current
document/generation/epoch request envelope. Host delivery success alone is
insufficient. The Host checks that exact pending intent, snapshot and current
grant again; expired, superseded or mismatched acknowledgements cannot revive a
ticket. Presentation-only delivery waits for this acknowledgement and never
fabricates a row reveal. A Collection session waits for locator adoption before
its existing physical reveal and rendered-row acknowledgement.

The acknowledgement proves locator adoption only. Once accepted, that locator
is target-local presentation state and may outlive the delivery TTL. The ticket
is never saved as future authority. Returning to a resource tab performs fresh
authorized reads before restoring an exact page and stable anchor; missing,
revoked or changed data yields an explicit unavailable state. Newer local
interaction must retire older pending restoration. The Webview owns its own
view-state persistence and this deferred replay; the Host owns all source,
metadata and preview authority. No resource rows or private drafts are copied
between documents.

Focused proof covers strict guards, a real later metadata page and exact header,
all native Open owners, target ACK matching, expiry, grant loss, supersession,
failure and disposal, together with unchanged session-row reveal. Source and
synthetic transport evidence do not establish installed VS Code tab behavior or
the lifetime of an outer editor blank frame. Rollback withdraws the resource
wire, typed ticket and Webview adoption/replay change together; it preserves the
earlier Sessions continuity amendment.

## Native Activity Bar entry amendment

The `jsonlViewSessionNavigator` Activity Bar container returns as **JsonlView**
so VS Code can retain the user's placement. It contains one new view,
`jsonlView.sessionsEntry`, titled **Agent Sessions**. The extension registers an
empty tree provider once per activation and disposes it with the extension.
VS Code owns the view's visibility, disclosure, focus and placement. The
retired `jsonlView.sessionNavigator` and `jsonlView.sourceDrop` business views
remain retired.

The view welcomes the user with **Open Agent Sessions Workbench**. That button
runs `jsonlView.sessionNavigator.openSessionsWorkbench`. The existing command
routes to the active JsonlView editor or opens the singleton workbench when
there is no active JsonlView editor. Selecting, collapsing or hiding the native
view only changes its presentation. The SPA owns source consent, enablement,
and catalog reads. The native view remains discoverable while Sessions is
disabled.

The container and view use `images/agent-sessions-activitybar.svg`, which the
npm and VSIX allowlists include. To roll back the amendment, remove its
contributions, empty provider and icon together. Existing commands, settings
and source data require no migration.
