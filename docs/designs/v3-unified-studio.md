---
id: "v3-unified-studio"
path: "docs/designs/v3-unified-studio.md"
title: "V3 Unified Studio and Host Boundaries"
kind: "design"
status: "proposed"
owner: "product"
tags: ["app-shell", "architecture", "history", "host", "intake", "webview"]
evidence: ["source:src/application/ports/session.ts", "source:src/extension/document-controller.ts", "source:src/webview/protocol-client.ts", "source:src/experimental/session-navigator/session-previews.ts"]
revisit: "before either first slice starts, and before enabling storage, Studio control or standalone Web"
rollback: "retain existing runtime and restore prior composition; preserve originals, copies, grants and recoverable metadata"
x-baseline-revision: "0df995e6c3179e39311de8e980ee770dd0492b42"
x-baseline-tree: "b815dc60b41b8aafd07ef861995bce244dcbd6fa"
x-input-design-sha256: "ffcf9849cb419545d4b600012dbae839dfda15a3e1f69722ecb932dba48d97fe"
---
# V3 Unified Studio and Host Boundaries

## Status and delivery boundary

This proposed specification refines the selected AppShell direction. It does not approve implementation, activate a protocol or claim installed functionality. [ADR-088](../decisions/088-v3-studio-host-and-material-boundaries.md) records the proposed ownership decision. The [milestone plan](app-shell-milestone.md) and [acceptance checklist](app-shell-acceptance.md) remain the delivery and validation companions. Independent architecture review must precede the two isolated implementation slices below.

This document retains the full target and its original gate plan. The bounded
local VS Code implementation now has a docked/floating Query Studio, embedded
Sessions drawer, and the History/import/selected Save As path defined by
[ADR-089](../decisions/089-material-history-storage-and-recovery.md). The
remaining standalone, storage-management and native-retirement gates are
separate. Source and focused tests establish those local mechanisms; an exact
candidate still needs its own build, package, installation and host readback.
The scenario matrix below is a target checklist, not a current run receipt.

| State | Contract |
| --- | --- |
| Actual at the pinned baseline | Existing VS Code Custom Editor, bounded engine, application session ports, DocumentController hooks, protocol-client correlation/cancellation, explicit Navigator authorization, separate Catalog/Collections stores and session-only previews. |
| Selected direction | 40px left command rail; one controlled 272px drawer or 0px closed; remaining reader canvas. History/Collections, Import/Paste, Sessions and Diagnostics have discoverable left entries. This revises the previous 260px layout. |
| Proposed first delivery | A: pure material DTOs/guards/application ports. B: isolated existing-VS-Code HostRuntime adapter. Neither is wired to App or effects. |
| Proposed later delivery | Studio-scoped control, Host material history and selected Save As, integrated shell, then explicit standalone Web. No new wire bus is authorized by A/B. |
| Deferred | 16 MiB chunked upload, Web server/CLI, new browser persistence, store consolidation and native contribution removal until their own gates pass. |

The prior standalone prototype's 43 checks cover its 260px mock only. A revised clickable 272px prototype, state transitions and real-DOM checks are prerequisites to UI implementation. No current layout, persistence, Web runtime or performance acceptance follows from this document. Package versions and dependencies remain unchanged.

## Existing owners to preserve

| Domain | Current authority and intended seam |
| --- | --- |
| Source bytes and engine | Original JSONL/NDJSON is read-only authority; retain bounded reads, physical RecordRefs, query/detail/follow/Problems and optional native fallback. No full source cache in Webview. |
| Session/query | Reuse `src/application/ports/session.ts`, existing DocumentController hooks and the existing query owner. `IntegratedJsonlSession.switchSource` is not an existing API; do not invent calls to it. |
| Document protocol | `shared/contracts` owns shapes/guards; `shared/transport` owns envelopes and exact-signal cancellation; `webview/protocol-client.ts` owns request correlation and generations. |
| VS Code Host | Existing `extension` owns trust, canonical paths/grants, native dialogs, CustomDocument/panel lifecycle, resource URIs and CSP. |
| Catalog | `infrastructure/navigator/catalog-store.ts` is a rebuildable provider projection, WAL/NORMAL; it is not durable user-history authority. |
| Collections | `collections-store.ts` and its exact-schema verifier, WAL/FULL, CAS, pending journal and receipts own user organization. Membership grants no source access. |
| Temporary previews | `session-navigator/session-previews.ts` owns session-only bytes and verified separate Save As copies. Existing previews need explicit verified adoption before restart-durable labeling. |
| UI state | Existing reducers and `PersistedWorkspaceState` hold untrusted UI hints. Host remains grant/history/copy authority. |

Native commands/menu/sidebar remain until an explicit action-parity map and installed-host evidence cover authorization, query, sorting, navigation, paste, connect, refresh and recovery. Real session/registered-file titles still directly open the reader; secondary details cannot replace that action. Opening a drawer never grants access, scans/polls, submits a query or registers history.

## A: pure material contract and application-port slice

A is independently reviewable L2 contract work. It creates only new files under `src/shared/contracts/materials.ts`, `materials-guards.ts`, `src/application/materials/{materials-model,materials-port,index}.ts` and focused tests. It does not edit shared envelope/type barrels, App, storage, source intake, package manifests or messages. A public export is an integration change owned by the later integrator. Application/private types and public DTOs stay separate; no VS Code, React, fs, SQLite or networking imports, side effects or module-time work.

### Exact v1 DTO profile

These are material value schemas, not callable messages. No current transport accepts them. All objects have exact allowlisted own keys; nested unknown keys, accessors/non-plain objects and invalid discriminants fail closed. Guards return a bounded fixed code, never echo raw input. Byte budgets use UTF-8, not UTF-16 length. Validate string/array limits before expensive parsing or concatenation.

| Field | Allowed shape/bound |
| --- | --- |
| `schema`, `version` | MaterialView fields: literal `jsonlview.material`, integer `1`. MaterialListRequest and MaterialPage do not accept these keys. |
| `materialId`, operation/receipt IDs | Canonical lowercase UUID strings, 36 characters. IDs are opaque, not filenames or grants. |
| `revision`, `sizeBytes` | Canonical nonnegative decimal string, no leading zero except `0`, at most 20 digits and at most unsigned 64-bit maximum; never a JS number. Revision is positive. `sizeBytes` may be null only for an unobserved source-reference. |
| `displayName` | 1..120 Unicode code points and at most 480 UTF-8 bytes, no control characters; label only. |
| `storage` | `source-reference` or `managed-copy`; immutable per material identity. No public source URI, blob path, arbitrary locator, raw grant or credentials. |
| `origin` | `studio-drop`, `studio-paste`, `studio-pick`. Ordinary opens have no fabricated material/import context. |
| `availability` | `available`, `unavailable`, `changed`, `unknown`; availability and history are independent. |
| `history` | Exact union: `{state:pending|unknown, operationId}`; `{state:failed, operationId, code}`; `{state:durable, receiptId}`. Pending is not retained. |
| `saveAttempt` | `{state:idle}`; `{state:choosing|saving|unknown|cancelled, operationId}`; `{state:failed, operationId, code}`; `{state:verified, operationId, receiptId}`. No optional keys from another case. |
| `verifiedCopyCount`, `savedCopy` | Integer 0..10,000; boolean equal to count > 0. Old copy facts survive new cancelled/failed attempts. |
| `copyReceipts` | At most 20 most recent receipt summaries, unique receipt IDs; selected verified attempt's receipt must be present. Aggregate verifiedCopyCount may exceed the page, but cannot be less than its verified count. |
| receipt summary | Exact `receiptId`, `operationId`, `materialRevision`, `kind`, `verification`, `targetAvailability`; optional bounded display label uses displayName limits. targetAvailability is available/unavailable/changed/unknown and independent of original availability. No savedPath or private locator. Native-path-verified requires verified. Browser-handle-closed permits verified/unverified; only actual readback verification counts as verified. Download-initiated requires unverified, targetAvailability unknown and is delivery-only. |
| MaterialListRequest | Exact required key `limit`; only optional key `cursor`. `limit` is an integer 1..200. The caller supplies its default 100 before calling the parser; the parser does not supply a default. |
| MaterialPage | Exact required keys `items`, `historyRevision`; only optional key `nextCursor`. `items` is an array of 0..200 MaterialView values. `historyRevision` is a canonical nonnegative decimal string, permits `0` for an empty history, has at most 20 digits and is at most the unsigned 64-bit maximum. Metadata only; total DTO serialization remains at most 512 KiB. |
| `cursor`, `nextCursor` | When present, a nonempty opaque string of at most 2,048 UTF-8 bytes. Optional means the key may be absent; explicit undefined/null is invalid. Cursor binding to history revision/sort and invalidation are use-case checks: stale cursors return stale-revision, never a mixed page. The use case also enforces result length at most the requested limit; an independent MaterialPage guard enforces only the context-free 200-item upper bound. |
| error `code` | Fixed enum: invalid-input, unauthorized, unavailable, source-changed, stale-revision, capacity, busy, cancelled, io-failed, recovery-required, unsupported. No raw error/stack/path. |

Legal: durable reference with unavailable original; available original and unavailable old saved-copy target; durable managed history and failed reader open; saving/cancelled/failed attempt with older verified copies; a verified copy whose original is now changed; unknown after timeout without declaring effect absence. Receipt verification is the historical copy fact and remains verified when targetAvailability later becomes unavailable/changed; it never promises the destination still exists. Illegal: managed-copy with null size; delivery-only receipt counted as verified; savedCopy/count disagreement; verified attempt without its verified matching-operation receipt; private locator/grant keys; negative/unsafe numeric bytes; lifecycle `saved-external` replacing storage. A guard validates representation, not that a claimed durable receipt actually exists. Only a trusted Host projection can assert those facts.

### Host-private models and port signatures

Private records keep canonical locator/access scope, managed blob ID, SHA-256, byte length and source/file observations. Observe held handle and current path: device/inode, size, mtimeNs and ctimeNs, plus the current bounded source fingerprint where available, following existing raw-export observation guards. Zero/unusable identity is unknown. Same name/size/mtime is not proof of the same file version. A same-size/same-mtime edit with changed ctime/fingerprint is changed; ambiguous equality cannot prove a byte snapshot and requires explicit re-observation/confirmation rather than silently replacing the recorded reference. Do not hash a huge original in full just to register History.

Public names for A are `MaterialView`, `MaterialHistoryState`, `MaterialSaveAttempt`, `MaterialCopyReceipt`, `MaterialListRequest`, `MaterialPage`, `MaterialErrorCode`, `parseMaterialView`, `parseMaterialListRequest`, `parseMaterialPage`, `canParseMaterialView`, `canParseMaterialListRequest` and `canParseMaterialPage`. Parsers return `{ok:true,value}` or `{ok:false,code:'invalid-input'}`; they do not throw on untrusted input. Successful `value` is a module-owned, deeply frozen inert descriptor snapshot, never the original input or any nested original object/array. Parsers preserve valid JSON field values without filling defaults, coercion or dropping keys; reject invalid or extra fields. The `canParse` functions return ordinary boolean parseability checks, never a type predicate narrowing the original unknown. Callers consume only a successful parser's `value`. Thus `{}` fails both request APIs, while `{limit:100}` produces a separate safe snapshot and true parseability. MaterialListRequest and MaterialPage accept only their respective keys above, with no extra schema/version keys.

Snapshot inspection is portable and bounded before serialization: maximum depth 6 (root depth 0), 100,000 visited value nodes, 15 own object keys, 200 array items and 2,048 UTF-16 code units per inspected string, followed by the stricter field-specific UTF-8/count bounds above. Only own enumerable data descriptors, plain/null-prototype objects, ordinary dense arrays and JSON primitives are copied. No property getter, coercion hook or input toJSON is called; reflection traps may throw and then return only fixed invalid-input. Reflection can invoke a Proxy's descriptor/prototype traps; graph/field/output budgets do not isolate arbitrary same-process trap CPU or side effects. No browser Proxy detector or pre-validation JSON clone is permitted. Validation and the single final UTF-8 serialization measure use only the owned snapshot; deep freezing traverses only that validated snapshot, and every nested output object/array is frozen. A reflective Proxy that supplies valid descriptors may yield a safe snapshot, but the original object is never certified, exposed as DTO output or read through its get trap. Revoked proxies fail; input mutation after parsing cannot mutate output. Canonical UUIDs permit existing UUID versions with standard variant bits; do not require a newly invented ID encoding. Schema guards reject duplicate receipt IDs and a receipt revision greater than the containing material revision. The 512 KiB serialization budget is checked after bounded structural/field inspection, never after first serializing arbitrary input.

This explicitly supersedes the first disconnected A candidate's original-reference/is-type-predicate API. Those unshipped helpers have no integrated product caller; removing isMaterial* in favor of canParse* and copied parser output requires no existing wire, persistence or App migration. The selected JSON product boundary remains straightforward: pass decoded unknown to parse*, consume the safe value only on ok, and keep unknown input out of typed consumers.

Application port names are `MaterialHistoryPort`, `MaterialAccessPort`, `MaterialCopyPort` and `MaterialOpenPort`; source/blob locators exist only in their private models. The application port declarations use opaque input types and AbortSignal, and Promise results containing typed unions. They import neither Host UI types nor provider-private stores:

| Port operation | Input → result / rule |
| --- | --- |
| `listMaterials` | bounded list request → page or stale-revision/unavailable; no scan/grant. |
| `resolveMaterial` | materialId + expected revision → private selected record or stale/denied/unavailable/changed. Never use active editor as a substitute. |
| `lookupOperation` | operationId → absent, accepted/prepared/verified/committed/cancelled/failed/recovery-required and stored result; unavailable lookup means unknown, not absent. |
| `acceptIntent` | operationId + canonical semantic payload digest + expected material revision + reserved budget → accepted/prior-result/conflict/capacity/busy. Same ID/digest has stable result; changed payload conflicts. |
| `commitHistory` | accepted operation identity + verified owned blob proof or authorized reference observation → committed material/receipt or typed failure. No byte/open effects in a DB transaction. |
| `recordCopy` | selected material/revision + operation + exact-byte copy evidence → receipt or recovery-required; never changes material storage/source. |
| `removeMaterial` | selected identity/revision + operation → tombstone/cleanup intent or conflict; never deletes original/Save As output. |
| `reconcile` | bounded pending-operation page → per-operation verified/partial/unknown outcome; no blind replay or sweeping unknown files. |

Private `MaterialVerifiedOperationEvidence` is a discriminated union: `{kind:'intake-owned-blob', selected, operationId, proof:MaterialOwnedBlobProof}` or `{kind:'external-copy', selected, operationId, evidence:MaterialExactCopyEvidence}`. lookupOperation's verified state stores the accepted intent plus this union. Both cases bind the accepted operationId and exact selected materialId/expectedRevision; an eventual adapter must reject mismatches rather than repair them. An owned managed-intake proof needs blob ID, exact byte length and SHA-256, and never fabricates an external destination or saved-copy receipt. External-copy evidence retains the verified receipt, selected identity/revision, operation, exact byte hash/length and private target. recordCopy/copyExact continue to use external copy evidence; this union does not weaken it. Compile fixtures must express both legal verified stages and reject an owned-blob proof mislabeled as an external copy. This is private type representability only; no verified effect is implemented or proven in A.

These are ports only in A; no fake implementation may claim idempotence, durability or recovery has passed. Later application use cases inject separate authorization, reader-open, verified-copy and history ports. No transport correlation IDs or synthetic document IDs belong in material DTOs. The access/copy/open ports declare current authorization plus re-observation, verified exact-byte-copy outcomes and independent open outcomes respectively; none imports VS Code Uri or opens an editor in A.

## B: independent VS Code HostRuntime slice

B owns only new `src/webview/runtime/{types,vscode-runtime,bootstrap}.ts` and focused tests under existing conventions. Reuse `WebviewOutboundRequest`, `PersistedWorkspaceState`, existing bootstrap/session shapes and protocol client. No App/HTML/shared-envelope edits, network/daemon/dependency, durable state or material use cases. Inject API access, dataset, event target and fixed diagnostic callback; importing modules has no acquire/listener side effect. An unsupported runtime reports unavailable; it never chooses an arbitrary server.

| Surface | Exact first-slice behavior |
| --- | --- |
| `kind` | Literal vscode-webview. Standalone-web is unavailable, not a working fallback. |
| `transport.postMessage(existingRequest)` | Resolve-only Promise of queued-locally or rejected with fixed send-rejected/send-failed/disposed. Pass the original request object without cloning/restamping/version or identity changes. Actual acquireVsCodeApi().postMessage returns void: this means local dispatch only. Defensive injected-channel false/throw/thenable-rejection tests resolve rejected and remain visible to the caller; they do not redefine the VS Code API. No unhandled rejection. Remote acceptance/completion still belongs to the existing correlated protocol. |
| `transport.onMessage(listener)` | Subscribe to the injected view's channel, deliver unknown values to the existing validator/client, return idempotent unsubscribe. Do not add a second correlation registry. Disposed adapters suppress late callbacks; two channel instances cannot cross-deliver. |
| `state.getState()` | Delegate once to current API; undefined/unavailable/non-plain/oversize state returns undefined plus fixed diagnostic. Do not invent valid source bindings or successful history. Existing reducer guards still validate individual restored query/filter values. |
| `state.setState(value)` | Metadata-only PersistedWorkspaceState, at most 256 KiB serialized UTF-8. Delegate or return unavailable/invalid/failed; successful delegate means stored UI hint in this Host API, not durable material history. API throw cannot fabricate success. |
| `bootstrap` | Immutable parsed legacy-document bootstrap: page size default 100, safe-integer clamp 20..500; documentId fallback dataset.documentId then uri then existing bootstrap sentinel; generation fallback bootstrap; epoch only nonnegative safe integer; preserve existing row order/startup/execution identity rules. |
| API access | Use the API already cached by webview-html; zero acquire calls when injected/cached. Otherwise lazy acquire exactly once per view access owner, shared across repeated access; never module-evaluation acquisition. |
| `dispose()` | Idempotently unsubscribe all owned listeners, forbid further send/state write and suppress late messages; never cancel another client's request owner. No socket exists in B. |

The existing legacy-document sentinel remains compatibility behavior, not an authorized source identity. A future empty Studio has no document binding and must not reuse that sentinel as a fabricated document. CSP, resource URI generation and API bootstrap remain with `webview-html.ts`; panel/custom-editor lifetimes remain with extension composition. B supplies no real-host proof for those boundaries. A later single integrator owns App/HTML wiring and keeps supportsMultipleEditorsPerDocument=false and current hidden-context behavior until separately reviewed.

Do not confuse the browser-side acquired API with Host-side `Webview.postMessage`, which returns Thenable<boolean>. Host true only indicates posting to the live Webview, not application handling, reader readiness or persistence commit. The current protocol-client registers pending correlation before sending; the later integrator must consume rejected send outcomes to reject/remove that exact pending owner promptly rather than wait forever or fabricate ACK. Test synchronous throw, rejected dispatch, dispose-after-registration and late replies at that composition seam. B alone does not change that pending map or claim this integration passed. Disposal settles owned pending dispatch wrappers as rejected/disposed and suppresses a later resolution; it cannot cancel a native send already handed to the API or undo Host effects.

L2-A requires meaningful legal/illegal fixtures for every union, cross-field invariant and bound, dependency checks and type/contract checks. L2-B requires cached/lazy acquire counts, unchanged message identity, false/throw/rejection, malformed/oversize state, invalid bootstrap, separate channels, duplicate subscriptions, unsubscribe/dispose and late events. Record their results against the selected candidate. Two unit-green slices do not establish Import→History→Save As or a working AppShell. A/B entry does not depend on future Web wire/receive-credit/shutdown or multi-process effect-fencing work: those block their dependent effect/transport slices, while A/B remain pure and disconnected.

## Later Studio scope and transport gates

No wire variant is added by A/B. Before Studio control integration, freeze a strict versioned direction/delivery union with workspaceId/viewId (Host-issued, at most 128 characters), requestId (existing 128 maximum), operationId for mutations, selected materialId/revision, and bindingRevision CAS. An empty shell uses that scope; current document v1 still checks documentId/generation/epoch. Connection epoch is additional outer link identity, not source epoch. Stale connection/view/binding is rejected before effects; exact acquired cancellation signal owns cleanup.

| Future operation / direction | Payload and result / error/cancel semantics |
| --- | --- |
| list materials/sessions, UI→Host request | bounded cursor/page selector; Host→UI correlated metadata page or fixed error. Authorized sessions only, no implicit discovery. Reads abort/settle on view disposal. |
| intake, UI→Host mutation | stable operationId/digest, origin, validated existing SourceDropMessage v1 or separately negotiated upload handle; Host→UI accepted/rejected, history receipt and independent document-open outcome. |
| open material, UI→Host request | selected materialId/revision + bindingRevision; Host reauthorizes/observes; opened binding or changed/unavailable/cancelled/stale. Late result cannot replace newer selection. |
| save selected, UI→Host mutation | selected materialId/revision + operationId; no client-supplied destination path; picker cancel, failure, verified receipt or unknown/recovery are distinct. Existing document SAVE_PREVIEW_AS with empty payload keeps its old meaning. |
| operation status, UI→Host read | operationId; absent/pending/committed/failed/recovery-required or unavailable lookup. Never auto-new-ID retry after timeout. |
| cancel, UI→Host control | exact request/view/connection and acquired operation owner; before effects cancel; after durable commit suppress stale UI but retain receipt. Cancellation is not rollback. |

Future fixed control errors include unsupported-version, invalid-message, wrong-view, stale-connection, stale-binding, not-connected, busy, unauthorized-source, source-changed, material-unavailable, capability-unavailable and operation-unknown. Unknown type/direction/extra fields fail closed; malformed replies cannot retire a pending request as completed. Complete wire DTO/guard and direction tables remain a gate before that slice; these names are not existing callable APIs.

Web states are idle→connecting→handshaking→ready→closing/closed. Before ready no application frames are queued: zero serialized offline bytes and no mutations; at most one latest read intent may be retained. Ready proposal: eight in-flight reads and one mutation per view; overload rejects busy, never silently drops correlated terminal replies. Disconnect settles/aborts reads, marks potentially accepted mutations unknown, clears buffers and old connection listeners. Fresh handshake reauthorizes and queries stable operation status before explicit retry; reconnect never flushes old mutation frames. Close/dispose is idempotent and all waiters settle by their reviewed timeout, with no expired mutation replay.

**Serialized wire budget is a blocking Web prerequisite.** Hydrated row/detail bytes are not JSON/envelope bytes. A 64 KiB control-frame candidate cannot cap existing ROWS/DETAIL. Before Web implementation select and test a wire-aware bounded projection with honest truncation or bounded fragmentation/reassembly plus receive credits. Freeze encoded frame/message/reassembly/queue counts, bytes and TTL against escaped Unicode/envelope overhead and worst existing replies. No invented 1/8/16 MiB cap may silently truncate valid envelopes. bufferedAmount alone supplies no receive backpressure. Until those numeric budgets and failure tests pass, standalone transport remains deferred; B preserves existing VS Code delivery unchanged.

## Material commits, recovery and storage staging

Preserve both current stores. The bounded local material phase uses separate
`materials/history.sqlite` and exclusive `materials/blobs/`, WAL/FULL and a
verified schema, with a single material mutation owner. Separate
application/material ports avoid overloading provider CatalogStore.
[ADR-089](../decisions/089-material-history-storage-and-recovery.md) accepts the
local subset and records the unimplemented lifecycle and fault-matrix limits.
Store consolidation remains deferred. Revisit it for measured operational cost
or an explicit single-file export requirement; a numbered recoverable migration
must preserve backups, identities, counts, CAS, pending commands and receipts,
concurrent-writer rules and interrupted-cutover rollback. No ATTACH/provider
write or lower Collections durability.

Persist accepted intent/digest and quota reservation before effects. Original URI intake records an authorized source reference without copying bytes; managed intake validates bounded bytes, records intended random blob ID/hash/length, creates exclusively, records ownership, writes/flushes/readback-verifies, then commits material+receipt in a short DB transaction. Reader open and ACK are separate outcomes after commit. A reference is not a byte backup; UI says original reference, not unsaved file. Ordinary open never inherits an Import banner by filename/timing.

Recovery scans bounded accepted/prepared/verified/committed rows. Crash after verified bytes but before DB commit reconciles owned bytes without inventing durable success; crash after commit but before ACK/open returns the same receipt. Unrecorded file creation/changed ownership is unknown and retained, never swept or blindly adopted. Partials/recovery stay quota-charged. Original missing/changed/revoked access is unavailable/changed/denied, no automatic rebind. Accepted mutation timeout means unknown until authoritative lookup. Cross-process unresolved owner takeover must prove quiescence or remain recovery-required; a timestamp lease is not fencing. No process/filesystem/SQLite atomicity beyond actual DB records, and no arbitrary power-loss immunity is promised.

Save As freezes selected identity/revision and source observation, not active editor. Native picker target is canonical authorized local path; reject existing target, original/alias, owned vault target and unsupported network paths. Persist target intent before exclusive copy. Managed bytes use immutable proof; large original uses bounded streaming and source observation before/after, destination flush/readback size+SHA verification. Concurrent change prevents exact-copy success. Receipt commit follows verified bytes; later editor-open failure leaves saved fact intact. Verified physical effect plus failed receipt commit stays recovery-pending, with preserved target/intent and no destructive retry. Never switch material storage/canonical source to the saved destination.

History's automatic recent group is a view projection. User Collection filing and source authorization are explicit separate operations through current CAS/journal owner. For managed-only material, the minimum flow is Save As then explicit existing Register and Add; new Collection material-reference kinds require separate review. Optional Collection failure/cancel cannot roll back the copy/history or imply a grant/scan/Navigator enabling. Removing History never deletes originals or saved destinations; managed cleanup needs verified ownership, no active readers and no references, with persistent cleanup intent and verified absence before releasing quota.

### Capacity and intake versions

| Proposed budget | Counting and rejection |
| --- | --- |
| Compatible inline v1 | Existing 1,048,576 UTF-8 bytes and 10,000 records, strict decoding/validation; unchanged in A/B. Original URI reader is not subject to those whole-file limits. Original malformed/blank/invalid UTF-8 follows existing reader/Problems support, not categorical inline rejection. |
| Initial local managed limit | ADR-089: 20 committed+reserved+recoverable items, 20 MiB including staged/reserved/unknown bytes; inline v1 remains 1 MiB/10,000 records per item. The earlier 100-item/2-GiB envelope is deferred pending workload and recovery evidence. |
| Initial reference/metadata bound | ADR-089: 1,000 references; 10,000 operation rows and 10,000 independent copy facts; one unfinished Save As with at most 1 GiB reservation; 64 MiB main DB pages. Conservative unmeasured limits; WAL/temp storage is additional. |
| Admission | One active mutation per material owner, four queued; reservations transactionally check aggregate quotas. Capacity/busy pauses new persistence and preserves existing data. Manage History/recovery is deferred. No LRU/FIFO silent eviction, journal deletion or conversion to reference. |
| V2 upload candidate | Separately negotiated version, max 16 MiB total and 256 KiB chunks; keep 10,000-record validation until separately versioned. uploadId/operation/digest/total/offset, bounded duplicate-hash handling, backpressure, status-before-explicit-resume, final exact hash/length/UTF-8/record validation. No full-file postMessage fallback. |

Pending/corrupt/unknown files remain charged until verified cleanup. Metadata/WAL pressure, disk full and record exhaustion fail honestly without losing old data; history pages use short read transactions. ADR-089's separate lock-only database is the explicit exception: SHARED reader owners and no-write rollback-only IMMEDIATE/EXCLUSIVE gates span the protected handle/effect lifetime, without material-data writes. Cross-process probes must verify that contract before durable writes. V2 requires chunk ordering/replay/cancel/disconnect/restart/concurrent-quota/final-hash faults and real transport evidence before enabling. No current detail hydration limit supplies an upload budget.

## Standalone capabilities and lifecycle

Standalone Web is deferred. It requires an explicit opt-in loopback Host, never activation-time daemon: default bind 127.0.0.1, random available port, explicit-port conflict failure; Host/Origin and client authentication before upgrade; ephemeral bootstrap secret kept out of logs/grant persistence; explicit normalized file grants and CSRF-resistant upload/download, no arbitrary path or automatic agent-directory access. Network authorization/security review precedes implementation. No LAN mode in first delivery.

Native-path-verified copy, browser-handle-closed and download-initiated remain different facts. Optional secure-context picker/handle capability may be unavailable; closing a browser stream does not prove a native path or exclusive no-replace semantics. Only read-back-verified handle content counts as verified bytes; download initiation never means savedCopy. Browser overwrite policy needs a distinct gate before activating that capability. UI preferences may later use bounded per-tab storage with in-memory fallback, never source bytes, grants, credentials or history authority.

Shutdown stops admission, invalidates links, aborts/settles reads and uploads, drains or classifies accepted writes, closes owned WebSockets and HTTP listener/process only; interrupted operations remain discoverable on restart. Grace deadline and ownership probes must be frozen/tested before server delivery. Server restart creates new session/grants, reconciles durable operations and never replays unknown mutations. Private stdio MCP remains independent; it is not a Web server. Current staging is win32-x64 only and has no Studio bin: a future CLI requires reviewed package/bin/assets/platform/Node/license contracts and install/registry readback before any npx claim.

## UI, implementation order and evidence

The rail is the command surface. Drawer close respects IME and higher-priority overlays/query/detail Escape; focus returns to the current visible enabled invoker, otherwise its visible rail entry. Test 800×600, 800×800, 1280×800, 200% zoom, themes/high contrast/reduced motion and internal scrolling. Distinguish supported DOM canvas drop from VS Code native interception; one gesture creates one operation, unsupported routes have a visible Choose files/Import recovery entry. Real Explorer drop requires installed-host evidence.

| Slice / owner | Dependencies and allowed scope | Exit / rollback |
| --- | --- | --- |
| A material contract writer | Architecture review; new pure material modules/tests only as above | L2-A/C evidence; unused modules removable. No persistence/wire/UI claim. |
| B HostRuntime writer | Architecture review; new runtime adapter modules/tests only as above; independent of A | L2-B/C evidence; existing App unchanged. No real Host/Web claim. |
| Integrator | A/B reviewed frozen candidates; sole owner of App/HTML/envelope/barrel changes | Interface integration/cancel/restore/regression checks before visible shell; preserve old composition rollback. |
| Material persistence owner | A + separate storage/recovery/quota ADR and fault plan | Real files/SQLite and crash boundary P evidence; disable writes while retaining recovery, never schema downgrade/delete. |
| VS Code/UI owner | Approved Studio wire, material adapter, revised clickable 272px design | D/H and exact package/install/reload I; native parity before retirement. |
| Standalone owner | Serialized budgets, authentication/file grants, upload/browser capability/exit contracts | W and package/platform evidence; separate authorized release/readback R. |

Evidence codes: A architecture, C/L2 contracts, P persistence faults, D real DOM, H real VS Code, W real standalone Web, I package/install/reload plus human acceptance, R authorized remote promotion/readback. This design does not record runtime gate results. A guard accepting a durable DTO is not P evidence; two L2 greens are not a user workflow. Run the product's required implementation checks for each actual candidate; documentation-only checks apply to this proposal. A candidate/input/package change invalidates its affected prior gates.

### Requirement and failure-scenario coverage

The following scenario identifiers preserve distinct required outcomes without making an external evidence workspace a product dependency. Their execution status belongs to the exact candidate's validation evidence; a requirement in this table is not a passing result.

| Requirements | Scenarios and next required gate |
| --- | --- |
| V3-01 layout; V3-02 left parity | S01 272px/40px viewport, S02 all left actions/direct-open, S03 native-retirement parity, S36 keyboard/IME/theme/focus: revised prototype then C/D/H/I. |
| V3-03 source/reader | S04 large original/query/follow/hash, S05 original Problems vs inline validation, S35 engine inheritance: C/P/D/H and representative measurement if changed. |
| V3-04 provenance | S06 original Import context, S07 stale ACK/view generation, S33 real native-drop limitation, S37 same-name/repeated gestures/paging: A/B local C only, integrated C/P/D/H later. |
| V3-05 independent facts | S08 legal/illegal state products, S09 delete/replace/same-length-time observations, S10 denied/revoked source: A local C, then P/H/W. |
| V3-06 commit/recovery | S11 lost ACK/same or changed intent, S12 bytes-before-metadata crash, S13 commit-before-ACK/open crash, S37 late receipt: P and D/H/W as applicable. |
| V3-07 budgets | S14 count/byte/metadata/recovery-full, S15 concurrent reservations and queue overload: C/P/W; no silent eviction. |
| V3-08 stores | S16 Catalog rebuild vs Collections durability, S17 journal/CAS/replay/migration interruption: P, unchanged stores first. |
| V3-09 selected Save As | S18 non-active selected copy/open failure, S19 prior success/new cancellation/partial, S20 existing target/alias/race, S21 browser facts, S31 exact CRLF/BOM/no-LF/multibyte bytes: C/P/H/W/I. |
| V3-10 explicit organization | S10 authorization, S17 existing journal, S22 automatic History vs explicit filing: C/P/D/H/W. |
| V3-11 transport | S07 stale results, S11 unknown mutation, S23 strict scope/version/cancel, S24 reconnect/two clients, S25 queue/timeouts/dispose: B local C, full C/P/W only after wire gate. |
| V3-12 reuse | S26 actual port/controller/client trace, S27 restore/bootstrap/resource/CSP: A/B local C, integrator D/H/W later. |
| V3-13 Web lifecycle | S21 browser limitations, S24 reconnect, S28 opt-in/grants/origin/shutdown, S38 actual CLI/package claims: deferred W/I/R, never implied by B. |
| V3-14 intake budgets | S29 v2 chunk faults, S30 inline byte/record/UTF-8 boundaries vs large URI, S31 exact bytes: A C for value bounds; later P/H/W. |
| V3-15 evidence | S03 parity, S32 candidate/package/install/reload identity, S33 host drop, S36 layout, S38 remote/package claims: exact applicable evidence, no stale-green reuse. |
| V3-16 measured inheritance | S34 representative performance-method evidence, S35 actual scanner/index preservation: no unsupported 10GB/40MB, 5ms, 60FPS or total-DOM promise. |

Architecture review must check AE01 pins/status/272px; AE02 owners/reuse; AE03 independent facts; AE04 strict scope/cancel/bounds; AE05 both crash windows; AE06 store/journal preservation; AE07 numeric admission; AE08 selected exact copy; AE09 authorization/organization; AE10 complete adapter/lifetime; AE11 opt-in Web/capabilities; AE12 prototype/actions/native boundary; AE13 actual engine/measurement; AE14 scoped writers/scenarios/evidence. Deferred wire, persistence, UI and Web conditions do not pass merely because A/B are isolated. Any unmet prerequisite blocks its dependent slice, not unrelated pure work.

## Primary references and review limits

[VS Code Webviews](https://code.visualstudio.com/api/extension-guides/webview) and [Custom Editors](https://code.visualstudio.com/api/extension-guides/custom-editors) own API/state/resource/CSP/lifecycle semantics. [Node fs](https://nodejs.org/docs/latest-v24.x/api/fs.html), [SQLite WAL](https://sqlite.org/wal.html) and [synchronous](https://sqlite.org/pragma.html#pragma_synchronous) limit exclusive-copy/durability claims; network-filesystem exclusivity is not assumed. [WebSocket](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket), [ws](https://github.com/websockets/ws), [File System standard](https://fs.spec.whatwg.org/) and [file access guidance](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access) separate connection enqueue, browser capability and verified storage. Implementation checks APIs against pinned project Node/VS Code support, not latest documentation alone.

No representative benchmark, power-loss test, browser compatibility sweep, installed candidate or remote delivery is established here. Original reference bytes are not preserved snapshots; large managed-source copying, cross-process Host ownership, browser overwrite semantics, final Web wire budgets and CLI packaging need their named later gates. Rollback preserves all user originals, saved copies, permissions, Collections journals and material recovery; disable new writes rather than silently downgrade/delete state.
