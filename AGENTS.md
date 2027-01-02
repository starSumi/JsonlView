# JsonlView Working Agreement

## Scope and Ownership

JsonlView is a read-only VS Code JSONL/NDJSON data studio with optional Agent
semantic profiles. This file governs the product checkout: source code, tests,
build scripts, CI workflows, public documentation, and decision records.

The product owns runtime behavior, source contracts, package manifests, and
reproducible build commands. An external validation workspace owns synthetic
fixtures, screenshots awaiting review, benchmark runs, host acceptance
receipts, and release readbacks. Those are evidence inputs, never product
runtime dependencies. Do not add state/, showcase/, private transcripts,
machine paths, credentials, or generated release candidates to this checkout.

The source JSONL file is always the authority; indexes, queries, schema
summaries, timelines, and session catalog rows are disposable projections.

## Runtime Model

- src/extension/ owns VS Code lifecycle, commands, source generations,
  cancellation, request handling, path/trust authorization, and delivery to the
  Webview. Pure message-shape and format guards belong to shared/contracts/.
  JsonlViewDocument owns per-document source reconciliation, follow recovery,
  and publication of the current snapshot. extension.ts composes documents
  and retains their public entrypoint. IntegratedJsonlSession remains the only
  owner that replaces the active engine and publishes the active profile.
  ProfileDetection owns bounded sampling and local provenance receipts.
  DeferredProfileDetection owns queued and in-flight sampling, source and
  profile identity checks, and stale-result retries. The session keeps
  foreground sampling, explicit selection, and background indexing.
  The document request gate checks the document before accepting a stale
  generation's cancellation or diagnostic action. Broadcast and correlated
  reply delivery use typed entry points and retain the v1 envelope.
  SessionsChangeDelivery owns coalescing, identity-bound retry, and accepted
  authority publication. Session Catalog location resolution canonicalizes
  cached relative locations and checks current containment before opening a
  target.
- src/extension/acp/ owns ACP protocol sessions, profiles, progress, and the
  operation lifetime primitive. diagnostics/acp-diagnostic-host.ts owns the
  active diagnostic session, routing, bounded transcript and shutdown.
  raw-export/ owns source export and recovery transactions;
  materials/ owns local History metadata, bounded managed bytes, exact-selected
  Save As, receipt delivery and bounded crash reconciliation. The Studio Host
  adapter composes existing trust, source grants, dialogs and document lifetime;
  material metadata never grants source access. Embedded Sessions reuse the
  Navigator's catalog, refresh flights and polling owner.
  experimental/session-navigator/source-authorization-transactions.ts owns
  source authorization and removal publication, compensation, and metadata-only
  admission. Its mutation methods queue the complete operation in call order,
  including any compensation. SessionNavigatorService retains discovery, scan
  admission and catalog writes. catalog-refresh-coordinator.ts owns the shared
  refresh promise, queued scope and scan pass cancellation. Publish the flight
  and first pass's cancellation before invoking synchronous invalidation or
  refresh listeners.
  catalog-source-probe.ts owns the shared background probe, last successful
  check times and one-use fingerprint observations. SessionNavigatorService
  retains polling eligibility, source admission, timer and refresh dispatch.
  studio-source-grants.ts issues pending Studio source
  grants and linked intake intents with shared expiry and capacity rules.
  SessionNavigatorService confirms grants and delegates publication to the
  authorization transactions. Initial refresh and Load More share the bounded
  catalog continuation in experimental/session-navigator/catalog-continuation.ts.
  catalog-page-coordinator.ts owns shared manual page requests, their loading
  status and commit receipts. Release the request and its loading status before
  notifying catalog-page listeners. The service retains source authority and
  invalidation.
  Recheck source authority and the exact catalog cursor before appending. A
  changed fingerprint retires the exact cursor and marks an update available in
  the same guarded catalog write, retaining committed rows. A
  repeated cursor stops pagination while preserving partial coverage, and a
  transient scan failure leaves the current cursor available to retry.
  views/sessions-workbench-provider.ts owns the singleton Studio panel,
  consumer and selected-target handoff; views/studio-reader-attachments.ts owns
  at most one active real-URI reader and one supersedable pending open. Reuse
  existing document services and independent grants; MCP access stays separate.
  reveal-text/ owns registered read-only text providers; trajectory/ owns
  bounded trajectory lookup; and mcp/ owns the extension sidecar protocol.
  integrated-session/ owns document session coordination and its profile
  policy; follow/ owns follow policy and recovery; observability/ owns host
  logging, telemetry projection, and lifecycle/error evidence; diagnostics/
  owns bounded host diagnostic envelopes and optional side-agent dispatch.
  observability/query-observations.ts owns each controller's query sequence
  and start/settled event projection. DocumentController owns query outcomes,
  source checks and request retirement before settlement.
  These are private domain folders, not separate packages. Keep
  extension.ts and src/mcp-server.ts as composition roots, shared contracts in
  src/shared/, and generic process lifecycle in packages/runtime/. Add folders
  for cohesive multi-module owners, not isolated helpers.
  Keep directly owned feature tests in the matching test/extension/<owner>/
  folder; leave cross-feature integration tests in test/extension/.
- packages/mcp-server/src/ owns the canonical MCP JSON-RPC/stdio/configuration
  and wire-contract implementation shared by the private CLI/library and the
  extension sidecar. Keep product source authorization/query adapters in the
  extension and standalone explicit-file grants in the package runtime.
  contracts/record-page-limits.ts owns the shared row-count and returned-byte
  ceilings, ordinal column aliases, and field sort-window check.
  src/shared/record-page-limits.ts is its product-side facade. Keep
  scan-consumption byte budgets separate from returned-page bytes.
  contracts/scan-budget.ts owns the pure next-record scan-byte admission check;
  src/shared/scan-budget.ts remains its product-side facade.
  contracts/record-page-reader.ts owns shared page request validation and
  errors. The application port re-exports those contracts and keeps the
  product RowPage response type.
  contracts/query-ast.ts and contracts/query-dto.ts own the bounded v1 query
  wire validators used by the product and standalone runtime. Use the AST
  guards for bare request predicates, bounded field paths and raw export
  predicate validation. Keep each caller's envelope and size checks local.
  Product consumers import through the corresponding src/shared/contracts
  facades.
  contracts/query-execution-port.ts owns v1 query admission, target dispatch
  and settlement. The application facade and standalone MCP bridge use the
  same port. Forward the deadline to the page reader even when the request
  omits examined-record and examined-byte limits. Source adapters retain
  their authorization checks.
  Stdio servers expose a bundled query guide through resources/list and
  resources/read. Guide reads never consult registered source paths or grants;
  advertised tool schemas own the accepted tool arguments.
  The package also owns the single portable session-catalog application/engine/
  infrastructure implementation; matching root modules are compatibility facades.
  Host-session grants remain extension-owned and separate from Navigator source
  registration. The private CLI owns explicit per-process directory grants.
  Neither registration nor a cursor grants content access. See ADR-091.
- src/application/ owns bounded use cases and ports. It must not import VS
  Code APIs, Webview code, or provider-private storage.
- src/engine/ owns bounded reads, byte/record indexes, parsing, schema, and
  query execution. It never writes the source file.
  `snapshot-validation.ts` owns baseline fingerprints, read checks, refresh
  classification, and the metadata-only index commit check. The engine retains
  queue scheduling and closes its source handle after queued work settles.
  `scan-admission.ts` owns scan deadline and next-record budget checks.
  Page scanners keep their own ordering of index reads and admission checks.
  `physical-row-page.ts` owns exclusive-cursor row selection, bounded
  lookahead, and continuation metadata. The engine owns snapshot policy and
  forward read-window eligibility. The scanner uses the selected snapshot
  check before returning the page.
  `field-sorted-page.ts` owns bounded field-sort candidate selection and page
  materialization. It applies the engine's scan admission and checks the source
  snapshot before returning a page.
  `ordinal-sorted-page.ts` owns physical-ordinal offset pages, including direct
  lookup and bounded predicate lookahead. It retains each path's budget checks
  around locator reads and asks the engine to verify the source before return.
- src/profiles/ owns additive Agent and dataset semantics. Profiles preserve
  unknown records and expose evidence paths for derived fields; bounded dataset
  adapters keep JSONL physical rows and raw values authoritative. The matching
  dataset-adapter and shape-discovery implementations under
  packages/mcp-server/src/profiles/ are canonical; product modules re-export
  that implementation so both entry paths share one owner. Provider-specific
  profile behavior remains in src/profiles/. Keep producer schema recognition
  separate from bounded semantic projection within this owner, and preserve
  unknown or malformed records for generic inspection.
  The explicit-only `dataset@1` profile uses neutral `other` projections with
  bounded summaries with evidence at the record root and inferred columns. Arbitrary
  role/model/tool fields never become Agent identities under that profile.
  Its zero-score detection cannot select it automatically, including when
  thresholds change; manual selection remains available with detection disabled.
  Dataset and Generic retain legacy bounded dataset scenes, while explicit
  projection booleans remain authoritative. See ADR-048.
- src/webview/ owns bounded UI state and rendering. It never receives or
  retains the complete source file.
  features/record-query/use-page-waterfall owns the optional accepted-page
  overview's local model and gestures. Its acceptedRowsRevision advances only
  on accepted ROWS; reader, snapshot and profile identity retire old callbacks,
  including same-generation page replacements and retained recovery rows.
  RecordTable remains the sole virtualizer, reveal, follow and physical scroll
  owner. Its rAF observation excludes overscan and pinned offscreen rows;
  chart activation shares the existing selected RecordRef and detail action.
  features/record-query/use-dataset-table derives one accepted-page Dataset
  lens from dataset@1; the Generic Dataset Table action uses the same explicit
  SET_PROFILE transition. Request both bounded scenes through RowQueryController;
  pending, stale or uncovered pages retire observations and captured actions.
  Dataset and neutral Generic never construct the Agent waterfall model.
  The overview uses the existing single explicit disclosure preference across
  pages. Header microcharts remain visible while collapsed; expansion alone
  builds semantic summaries, large distribution cards and overview details from
  accepted rows and never sends a disclosure-only GET_ROWS. Ordinary source-column
  coverage stays available without an invented semantic scene or target.
  Cards and header microcharts share one bounded accepted-page column analysis
  across disclosure changes; hidden, pending and retired pages drop observations.
  RecordTable owns the measured header height shared by virtualization, row
  translation, viewport anchors and physical reveal, including plain-mode return.
  Physical reveal centers within the client space below that header, then clamps
  at page edges; a short viewport still requires observed positive row overlap.
  Category filters retain exact typed primitives and current stable source paths.
  Dataset lens gates the waterfall builder without changing its saved preference.
  extension/waterfall-preference owns one versioned globalState presentation
  choice for native and Studio. First use is collapsed; only explicit toggles
  write, serially. Collapsed skips model/layout/SVG work. Restoration and
  broadcasts never query records or loop-write. Brush and visible-row state
  remain page-local and never enter persistence or query filters.
  styles/scrollbars.css owns the four opt-in native-scrollbar primitives:
  jv-scroll-hover, jv-scroll-grid, jv-scroll-pane and jv-scroll-popover.
  Mount them on existing overflow owners in either shell. Keep overflow,
  gutters, geometry, virtualization and scroll/state lifetime with those
  owners; do not add a scrollbar engine or competing per-surface styling.
  Container hover/focus changes the effective thumb color variables; native
  part hover/active rules retain their priority and forced-color token roles.
  features/app-shell/ owns shared embedded/standalone left-pane composition,
  StudioRailAction's existing Lucide glyphs and shared workspace rail sizing,
  StudioSessionsTree's bounded compact provider/source/session presentation,
  and container-clamped preferred width through use-left-pane-resize and
  left-pane-width. Reserve only in-flow right-pane width, independently of
  Inspector modality; overlay placement occupies no grid column. Reobserve
  layout/visibility changes while preserving the user's preferred left width.
  Catalog and authorization remain Host-owned.
  `reader-startup` owns READY retries, retained-reader resume, and startup
  receipts per mounted reader. The workspace protocol subscribes before READY
  and owns accepted source identity for incoming messages.
  `reader-page-supplement` shares the projection check for automatic hydration
  and failed rows, and retains the viewport retry before the query controller
  consumes the reply. Readable append preserves that retry. Source replacement
  and profile changes retire it.
  Operations uses the existing request registry and document identity for an
  explicit, cancellable safe-configuration read. Its six sections never read
  on entry or resume; hidden, retired and replaced readers clear settings.
  Query templates compile through the existing bounded row-query path. Draft
  ownership includes startup, document, generation and epoch; only explicit
  Run applies staged filters and mode. Visibility and placement retain a live
  owner's draft, while source retirement invalidates it synchronously.
  Both Sessions shells report failure at the actual owned discovery,
  confirmation, attention, enable or refresh step. They share the
  session-browse-flow policy for stage progression.
  session-browse-coordinator owns the standalone flow identity and ordered
  transitions. Each shell correlates replies with its active browse request
  before applying a step and owns its transport and lifetime.
  Internal version-1 done replies may include only the closed, path-free source-unavailable,
  grant-invalid or grant-expired reason. Old replies without a reason remain
  valid; Host and Webview changes ship together, with no mixed-bundle promise.
  An unavailable explicit root never silently falls back or authorizes a source.
  Gemini, OpenCode and AgentsView entries disclose explicit-root JSONL/NDJSON
  adapter capability rather than promising their native history formats.
  Navigator source/session/Add source/Connect source menus share useLightDismiss;
  row-menu Escape returns to its tree item before any pane Escape action.
  Native and standalone workspace rails keep the same button and icon geometry
  through the first session handoff; each shell owns its available commands,
  callbacks, focus and current/expanded/disabled state.
  features/detail-splitter/ owns shared pointer/keyboard resize lifetime;
  right-detail width reserves the existing 460px primary area and 5px
  separator within the measured workspace, without a proportional width cap.
  left-pane composition preserves the existing right-detail defaults and
  each Webview's existing state-persistence boundary.
  Sessions navigation commands retain active-JsonlView SPA reuse and the
  singleton workbench fallback. Opening a concrete session reader always uses
  the persistent Studio shell. A first handoff from a native editor may change
  the frame once; subsequent selections keep the left rail mounted while
  replacing its reader. Transfer the bounded one-shot selected-target lease
  through that handoff and recheck Host authority before consumption. Direct
  native JSONL opens keep their real URI and lifecycle.
  features/studio-reader/ owns the address-scoped reader runtime and UI.
  Studio's MCP and diagnostics workspaces project the current reader's real
  tools into attachment-scoped shell DOM hosts. Keep those host refs stable;
  guard local diagnostic effects and transport with the current attachment.
  Host attention and reader data activity are separate: resource routes pause
  data, follow and READY work while admitting only their selected tool actions
  and client-owned cancellation. Explicit session and session-reference opens activate
  Sessions before the new reader handshake; tool pages never fabricate epochs.
  The stable Studio shell owns one physical Inspector, its visibility, logical
  Session info/record selection and raw width preference. Its workspace-tab row
  owns the sole embedded layout controls. An address-scoped typed presentation
  port projects App's existing record tabs and body into stable shell hosts;
  App alone owns detailTab, record selection, requests, cancellation and lineage.
  App imports drawer interaction and hydration hooks through the detail-drawer
  public entry point; their widget implementation modules stay private.
  Exact registration cleanup cannot retire a newer reader's actions. Embedded
  HIDE_DETAIL cancels reads but retains bounded current detail, tree and scroll;
  hidden record views suppress automatic hydration and recovery.
  Studio record-row activation owns its pointer gesture through click; generic
  outside dismissal must not close and reflow its grid during pointerdown.
  Blank reader background and non-record header input retain outside dismissal.
  Native CLOSE_DETAIL retains its clearing behavior and local controls. Measured
  clamping never overwrites raw width or transfers document state. See
  docs/designs/studio-chrome-inspector-plan.md.
  Each new attachment has fresh identity and a navigation revision, independent
  of the document snapshot. Reject stale messages and mark a session current
  only after its matching authorized physical reveal. A pending target cannot
  replace the last confirmed marker merely by being requested or attached.
  `use-studio-reader-attachment.ts` owns these Webview transitions for both
  shells. Update the address synchronously to retire captured actions, and
  preserve physical confirmation when the catalog only clears its current row.
  Keep Session info's exact inspection intent separate from that marker;
  resolve metadata only from the current accepted authorized catalog
  projection, with unavailable targets and intent/reader ownership governed by
  ADR-093.
  Automatic same-snapshot profile publication replaces only a pending reveal's
  page/render owner after query reconciliation. Keep the original Host intent
  and deadline, reject old page/render callbacks, and acknowledge only the new
  physical render. Explicit profile input and authority/source changes cancel.
  Normal superseded replacement retains that marker while the replacement
  loads. Terminal retirement clears the retired reader's confirmation or the
  confirmation it displaced. An older retirement cannot clear a newer reader.
  Only revealSelected's stale-location update-available notification may use
  the private Sessions change reason `catalog-hint`. It preserves reader and
  current-page state while the existing guarded refresh handles metadata.
  Unchanged background probes emit no change event or refresh. Failed and
  cancelled checks retain the last successful check and remain retryable.
  Catalog refresh, including changed inventories and initial scans, uses
  `catalog-refresh`; the Host reobserves the current physical document without
  replacing it. Source grant/trust/enablement changes retain authority invalidation. Claude
  probe and scan fingerprint the same bounded stat inventory across pages.
  Only a successful guarded catalog append emits `catalog-page`, after its
  flight/status cleanup. Loading, failure and cancellation emit no global
  invalidation. A Host-only commit fact grants no document access. Keep the
  acknowledged physical attachment, query, rows and reader-local state while
  refreshing catalog branches against current generations without old cursors.
  Accepted-reader authority follows current source grants, independently of
  catalog membership. Pending opens and transferred handoffs still require
  their exact catalog generation. Reobserve the captured physical document
  after metadata changes; failure retires only that exact attachment, never B.
  Catalog paging must not reopen a document or synthesize another SHOWN.
  Missing or unknown reasons and all other notifications retain authority
  invalidation. Coalescing prioritizes authority above refresh above page above hint,
  retaining failed delivery
  for its current owner and admit required authority delivery before a reader.
  Retain context only for the singleton Studio. Hidden or inactive reader
  admission stops and owned work is cancelled; retained UI grants no access.
  Before active state resumes, the Host validates current source and authority,
  then the retained reader performs a fresh READY handshake. Failed validation
  retires the reader. Disposal releases its consumer and all attachment work.
  Reader operations require their explicit current target; never fall back to
  a background native document or another attachment. See ADR-093.
  For split custom editors, resolve the visible reader for the active tab group
  before exporting, rebuilding or querying the current resource. Scoped export
  query and selection evidence belongs to the view that received it. Recheck
  the captured authority before publication. Reject ambiguous title actions
  when multiple visible splits share the native URI. Replay any pending reader
  retirement when a hidden native panel completes READY again.
  Keep Query Studio placement in the workspace shell and route the draft and
  MCP Operations through the current attached reader.
  Existing output logging records fixed reader-retirement causes and continuation
  outcomes only; never include source paths, session labels or content.
  Save drawer and preferred width independently of reader query/rows/detail,
  snapshot and Host authorization/catalog state. Preserve bounded Sessions
  page locators, branch disclosures, sort and a stable viewport anchor; restore
  only against a matching authorized page, with selection separate from focus.
  Explicit local input retires pending restoration and a bounded timeout
  releases its neutral loading view. Clear revoked labels and keep the tree
  mounted across pane switches without moving reader focus. External width
  application has its own revision; local feedback must not end a resize drag.
  Sessions tree disclosure keeps root rows, scope and cursors independent of
  source and parent branch pages. Source rows retain counts and cached,
  loading, error and not-scanned states without inline snapshot timestamps.
  app-shell/session-tree-pages and
  use-session-tree-pages own bounded branch projection and serialized reads;
  collapse, root replacement and authority changes retire matching late pages.
  Browse cached sessions reads the addressed branch without changing root
  scope, sibling rows or selection. Provider/source/native identities, not
  labels, own disclosure, requests and pages. Visible glyphs and ARIA use the
  same expansion state. Enter opens a session once; Space and arrow keys own
  disclosure. Leaves have no toggle. Read-only list admission may target an
  independently authorized source under the same provider/sort/revision;
  open/load-more use their exact selected identity and current generation.
  Other action scopes remain exact. Recheck live source
  authorization after awaited projection before publishing rows.
  Collections and Preview native opens may carry bounded resource-return
  locators on the same expiring target ticket. Presentation-only tickets have
  no session or row identity and require a current intent/document/epoch adoption
  ACK. Their HTML seed contains only Document display state and a pending flag.
  Adoption saves a locator, never a grant or restored-data claim; later resource
  reads recheck current authority. Preserve each existing native Open owner.
- src/shared/contracts/ owns serializable contract shapes and stateless format
  guards, organized by identity, envelope, record, query, navigation, intake,
  and errors. Keep src/shared/types.ts as a compatibility re-export barrel.
  src/shared/transport/ owns envelope creation/stamping, request-ID
  correlation, and CancellationRegistry lifetime only; it must not become a
  second owner of contract shapes or authorization policy. The extension owns
  filesystem path sandboxing and workspace-trust authorization. Direction
  mappings fail closed for unknown message types and remain exhaustive when a
  request or host message variant is added.
  Cancellation cleanup requires both the request ID and the exact acquired
  AbortSignal. A handler without a registration, or a late handler whose ID
  has been reused, cannot retire another operation's cancellation owner.
  Acquire the registration before invalidating projections, recording a first
  request or observation, or advancing a rebuild sequence; rejected duplicate
  IDs must not change another operation's lifecycle state.
  The Host's document request admission owns replay history for each view.
  Studio and Material each admit up to 1,024 IDs. Sessions, MCP, Operations,
  and Waterfall each admit up to 4,096. Settling or canceling a request never
  makes its ID reusable within its family. Reserve the ID before replacing a
  pending request so synchronous abort listeners see the same limits.
  Sessions Collections, destination and preview reads have independent UI request
  owners. A replacement cancels only its own projection; Host read admission
  must not retire sibling reads or explicit action/dialog ownership. Attention,
  source identity replacement and unmount retire every projection lane while
  retaining the existing revision, generation and epoch fences.
- Conversation and dataset scene projections are optional bounded row data,
  never a second query or source identity. Preserve physical records, reading
  anchors and exact selected-record details across display modes. Dataset
  aggregates state sample scope and inspection limits; declared token counts
  and observed array lengths remain separate. Row projection capability is
  orthogonal to physical query identity; view changes reuse the existing query
  controller and preserve viewport state. Legacy callers retain default scene
  projections, while metadata-only inspection skips display-row materialization.
  See ADR-048.
- native/jsonl-core/ is an optional accelerator with a portable fallback.
  The qualified Windows SQLite session adapter additionally requires its native
  metadata path-chain lease as a safety prerequisite, not an optimization.
  Missing capability, lease conflict, unsupported platform or unsafe storage
  fails closed before database queries. Existing file tools retain their portable
  reader. Keep the lease through SQLite close and release it on every error path.

The runtime has no required network listener, hosted control plane, source
mutation path, arbitrary command execution, or provider database write. An
explicitly launched dist/mcp-server.cjs stdio process is an opt-in read-only
adapter; it requires an allowlisted source environment and is never started by
activation. ACP is similarly explicit and provider-neutral.
ACP v1 session MCP stdio entries use typed environment-variable arrays. Supported
authentication methods are advertisements, not a login requirement. Agent RPCs
receive protocol replies; tool permissions use a native once-only picker and
default to cancellation on dismissal, cancellation or close. Never infer or
persist an authorization, and never select an option the agent did not offer.
Validate an ACP response envelope and bounded error before removing its pending
request or timer; malformed replies reject all outstanding work and close the
owned process without throwing from the transport listener.
ACP UTF-8 pipes preserve characters across chunk boundaries; outbound lines
respect the same 1 MiB cap, and updates belong to the active session only.
Explicit ACP diagnostics show native cancellable stage progress and elapsed
time, with a status-bar entry while notifications are hidden. Retire superseded
progress and suppress its late result. Log only fixed stages, allowed error
metadata, timeout limits and numeric RPC codes; keep stderr and RPC error
bodies out of Output. A prompt timeout means submission may already have taken
effect and must never trigger automatic resending. See ADR-079.
MCP stdio EOF or output failure stops admission, cancels owned reads and
suppresses late publication. Oversized input stays discarded until its newline.
Activation conflicts may publish a metadata-only diagnostic through the
optional `jsonlView.sideAgent.receiveDiagnostic` command only after an
explicit user action. The dispatch is provider-neutral and may include a
Rust-generated MCP request plan. Delivery failure falls back to a bounded
clipboard path, and never changes activation safety or includes source data.

## Toolchain

- Use the fnm-selected Node version from .node-version and the pnpm version
  from package.json.
- The development toolchain requires Node >=22.12.0; the repository pins
  Node 24.15.0.
- scripts/check-docs-mermaid.mjs uses the pinned mermaid 12.4.1 parser to
  validate fenced Mermaid diagrams without rendering.
- Record table virtualization uses TanStack React Virtual 3.15.6 with
  virtual-core 3.22.4.
- Install with pnpm install --frozen-lockfile.
- The @napi-rs/cli dev dependency is pinned to 3.12.0 for pnpm native:build;
  validate generated add-ons with pnpm native:verify.
- Dependency maintenance keeps the Biome schema aligned with its pinned CLI,
  pairs CodeQL init/analyze revisions, and reviews locked Rust license notices
  before promotion. Workspace overrides pin audited transitive dependencies to
  patched versions in pnpm-workspace.yaml and pnpm-lock.yaml. Re-run the full
  audit and frozen install whenever override parent packages change. A
  dependency-only PR still updates this build contract. OTLP metrics uses
  exporter 0.302.0 with API 1.10.0 and resources and SDK metrics 3.1.2; keep
  the SDK peer providers aligned on API 1.10.x.
  The private @jsonlview/bridge and @jsonlview/runtime workspace manifests
  declare ws ^8.23.4 and pnpm-lock.yaml resolves 8.23.4. Keep the direct
  package ranges and lock resolution aligned, and validate with package-local
  build and test commands.
  The native lockfile resolves memchr 2.8.4 within the Cargo.toml 2.8.3
  requirement. Newline scanning uses memchr and memchr_iter; generated notices
  retain that locked crate's COPYING and LICENSE-MIT without an override.
  The native lockfile resolves napi 3.18.0, napi-build 2.8.0, napi-derive 3.9.0,
  napi-derive-backend 9.0.0, and napi-sys 3.4.1. Update the runtime and derive
  crates together so generated bindings resolve the corresponding runtime
  symbols. Their crates omit license files, so the notice checker verifies
  each reviewed MIT override against its upstream revision and license digest.
  Biome uses CLI 2.6.8 with the matching 2.6.8 configuration schema.
  The CodeQL workflow pins init and analyze to
  536ab0cf61cdc964bbc218ac93b5274e7c297b2c (v4.39.7).
  All setup-node workflow steps pin v7.2.0 to
  8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce. Its Node 24 action runtime requires
  runner >=2.327.1; project Node remains 24.15.0 with pnpm 10.26.0.
  pnpm caching remains explicit via cache: pnpm after pnpm/action-setup;
  steps without cache do not auto-cache this pnpm project. Registry auth reads
  NODE_AUTH_TOKEN without a dummy fallback; retain the existing publication auth.
- Workspace commands use Turborepo 2.11.14. Preserve the turbo.json task graph:
  build waits for dependency builds and caches dist/**; tests wait for local
  and dependency builds, while typecheck and test declare no cached outputs.
  Validate workspace command plans with --dry=json after Turbo upgrades.
  The bridge and runtime require ws ^8.23.0 and share the lockfile resolution.
  npm artifact inspection uses the workspace-pinned patched tar release with strict, streaming entry validation.
  VSIX staging uses @vscode/vsce 4.1.1 with dependency traversal disabled,
  explicit output paths, and relative-link rewriting disabled. Keep the staged
  content allowlist and archived README, bundle, and native-byte verification
  as independent checks before promotion.
- PowerShell release workflows parse package.json with -AsHashtable to preserve
  case-distinct compatibility setting keys. Validate decision headings with the
  CI --base/--head form of check:docs-index before source promotion.
- Use host-native paths and file URI round trips in cross-platform fixtures.
  Test optional-addon protocol routing independently of installed artifacts,
  and retain an explicit real-addon or unavailable-host integration check.
- Standalone Rust tests enable napi/dyn-symbols so Linux test executables do not
  require a Node host at link time. This test-only feature does not change the
  production addon build's feature selection.
- Root and runtime tests use Vitest 5.0.3 with its matching coverage provider;
  root Vite is pinned to 8.2.4 for the supported test-toolchain peer boundary.
- Do not make CI or cloud jobs depend on a developer PATH or FNM_DIR.
- The Vitest suite uses two isolated thread workers to bound process-startup
  and temporary-I/O contention. Keep default test timeouts, file isolation,
  and the complete test set; native addon compatibility remains part of the
  full suite. This follows Vitest's performance guidance for thread pools.
- TypeScript source imports use explicit owner aliases declared in
  \`tsconfig.json\` (\`@shared/*\`, \`@application/*\`, \`@engine/*\`, \`@profiles/*\`,
  \`@webview/*\`, \`@features/*\`, \`@widgets/*\`, and workspace \`@runtime/*\`,
  plus the remaining top-level owners). Vitest derives its absolute aliases
  from that map and esbuild pins
  the same \`tsconfig.json\` with the product root as its working directory.
  Same-directory imports stay relative; public Webview facades remain the
  checker-visible entry points, and aliases never change runtime package
  exports.

## Mandatory Commands

Run these commands for a normal product change:

    pnpm check:agent-spec
    pnpm check:docs-index
    pnpm check:contract
    pnpm review:modules
    pnpm check:typescript-erasable
    pnpm check:typescript-gates
    pnpm check:typescript-tests
    pnpm check:biome
    pnpm typecheck
    pnpm test
    pnpm build
    pnpm verify:execution-identity

The CI form of check:agent-spec (the agent-spec-lint guard) receives --base
<commit> --head <commit>.
It fails when a core source or build contract changes without a corresponding
update to this file. Add or remove a mandatory command only by updating this
section and the checker in the same change.

Use narrower gates when appropriate:

- scripts/check-biome.mjs owns complete baseline-scoped changed-file selection;
  bound invocation length without dropping files, diagnostics or batch failures.
  Keep the AppShell, RecordTable, and Query Studio placement DOM smoke paths
  in the Biome file scope.
- pnpm exec vitest run <test-file> -t <test-name> for a focused behavior
  change; do not pass an extra `--` through the pnpm script runner.
- pnpm native:check, pnpm native:fmt, pnpm native:clippy, and pnpm native:test
  for native changes.
- Extension release preparation requires the same-revision Linux CI quality
  gate, including full coverage. The Windows package job preserves checkout
  line endings and runs its native checks, type checks, and paired VSIX
  preflights before retaining release artifacts.
- Windows PR coverage and npm release checks preserve checkout line endings,
  require Git history for revision checks, and resolve the runner temporary
  directory to its native filesystem path. Source CI verifies coverage,
  native builds, and provenance. The manually dispatched extension workflow
  owns npm and VSIX candidate creation and pair verification.
- Keep showcase image and format-document paths relative in the source README
  and package-local artifacts. Both registry VSIXs share one README projection:
  allowlisted images use GitHub Raw URLs and the retained format document uses
  a GitHub blob URL, all pinned to the candidate commit. Verify the archived
  README against the staged bytes and check the pinned links on the pair.
  Publish the approved packages unchanged; upload flags do not rewrite a
  prebuilt VSIX.
- Protected extension delivery requires local installation and reload evidence
  for each hosted VSIX. An isolated reload receipt is verified again against
  that target's hosted preflight and manifest; it cannot replace installation
  evidence or turn an operator assertion into a verified reload.
  Keep raw window identifiers out of dispatch inputs and exercise the protected
  delivery verifier in the PR quality job as well as in the release workflow.
- GitHub Release delivery enters through manual dispatch of
  `.github/workflows/github-release.yml` on `main`. Require the commissioned
  candidate to be an ancestor of the dispatch SHA and the existing version tag
  to resolve to that approved candidate commit, reuse
  only its commissioned VSIXs without rebuilding, and require approval from
  the protected `github-release` environment. Never backfill implicitly or
  publish on tag push. Verify draft bytes before publishing, then read back
  both public VSIXs anonymously and confirm Latest advances only to a newer
  stable release and stays unchanged for a prerelease.
- The optional real-DOM RecordTable smoke requires an explicit Chromium
  executable and an output directory outside this checkout:
  `node test/webview/record-table.dom-smoke.mjs <chromium-executable> <external-output-directory>`.
- pnpm check:changelog -- --base <commit> when implementation files change.
- pnpm package:vsix:candidate and pnpm package:npm only for an explicitly
  authorized release candidate; keep their outputs outside this checkout.
- A package version change is a release-contract change: update CHANGELOG.md,
  rerun the full mandatory commands, and bind every candidate artifact to the
  clean revision before any registry promotion.
  Check that the candidate version is not already present on the destination
  registry before preparing it for promotion; do not retry with altered bytes
  under an existing version.

The protected `publish-marketplace` job in `extension-publish.yml` must
use the dedicated `extension-publish` environment and explicitly select OIDC.
Open VSX uses the separate `open-vsx-publish` environment and federation.
Before dispatch, independently verify the environment's protection rules and
exact Marketplace policy; the readiness variable does not verify either. If
OIDC fails, stop without a PAT or any other credential fallback. Publish the
exact approved Marketplace VSIX unchanged and verify the registry serves the
same bytes.

## Change Contract

Before editing, classify the highest applicable change class:

| Class | Scope | Required gate |
| --- | --- | --- |
| C0 | Wording or product-local test fixture | focused check |
| C1 | One-owner behavior | unit tests, negative case, rollback |
| C2 | Shared contract, lifecycle, format, or concurrency | ADR or update, integration and failure tests |
| C3 | Parser, native code, dependency, security, or performance boundary | current primary-source check, baseline benchmark, fault injection, audit |
| C4 | Release, migration, credentials, or irreversible external action | independent review, provenance, authorization, remote readback |

Every non-trivial task brief states:

    goal / scope / owner / invariant / change class
    current source identity / standards or ecosystem checks
    accepted alternative / probe and expected metric
    failure cases / validation level / known unknowns / rollback

Do not call a library or framework best from version recency alone. For a
language, runtime, dependency, public format, security boundary, or
performance claim, consult a current primary source and record compatibility,
maintenance, and rollback trade-offs in docs/decisions/.

## Correctness and Security

- Use absolute byte offsets. Serialize values that may exceed safe JavaScript
  integer precision as decimal strings across IPC.
- Use `src/shared/scan-budget.ts` for row and problem scan limits and
  validation. Keep deadline clocks and error reporting in the calling adapter.
- Use `src/shared/problem-page-limits.ts` for the Problems page entry limit.
  The Webview caps Problems requests independently of the table page size.
- Treat filesystem notifications as invalidation hints and re-check source
  state before incremental work.
- Keep messages bounded and reject stale generations.
- Internal Navigator reveal uses a correlated single in-flight request and an
  exact document/generation/epoch acknowledgement after DOM visibility checks.
  Keep source/authorization rechecks, cancellation and watchdogs; message delivery
  alone is never `shown`. No external reveal bridge is enabled. See ADR-067.
- Native record text uses the existing detail action, a host-resolved source,
  strict generation and index coordinate checks, and an opaque read-only URI.
  Refuse partial/invalid UTF-8 text, cap each record at 1 MiB and cumulative
  output at 4 MiB, and release references on close or failed opens. Source
  observations must not start whole-file fingerprint work. The text read also
  compares bounded original prefix/tail fingerprints before and after content;
  this does not prove unchanged unobserved middle bytes. See ADR-068.
- Whole-source raw export is an explicit open-document operation, independent
  of query filters and sort. Preserve exact bytes, the 1 GiB budget, source
  identity/authorization checks, cancellation before publication and same-directory
  hard-link no-replace commit. Never remove an unverified destination. See ADR-069.
- Scoped raw export copies complete physical records, including each separate
  delimiter; RecordRef.byteEndExclusive is the content end. Only successfully
  delivered current GET_ROWS/GET_DETAIL results authorize native query/selection
  scopes. Freeze the picker intent and keep output in physical ascending order.
  Persist the immutable Host operation ID, selection digest and source observation
  before scanning, and flush prepared inode/digest evidence before no-replace
  publication. Inspect uncertain operations before any explicit retry; a committed
  receipt prevents recreating an output subsequently removed by its owner.
  Restart recovery uses a fresh current document grant plus the original URI,
  profile revision and exact device/inode/size/mtimeNs/ctimeNs observation; random
  session IDs cannot be reused as durable identity. Retain pending/corrupt journals
  and never evict them to admit new work. See ADR-072.
- Generic dataset previews use fields from the selected physical record. An
  ordinary nested payload must not replace its top-level fields; recognized
  event and tool envelopes retain their profile semantics.
- ShareGPT, VirtualHome, and the pinned `sft-master` conversation/keyword-result
  families are bounded JSONL semantic adapters. They preserve the physical row
  and Raw value; top-level JSON arrays remain an explicit unsupported-framing
  fallback until a structural JSON format adapter exists.
- Display columns are independent of query predicates. Visibility changes stay
  local when the current row projection covers every required column; missing
  fields and projection overflow still require a bounded page refresh.
- Resolve inferred columns after bounded page hydration in either physical row
  order, including the first request on a fresh engine. Preserve explicit empty
  columns, profile defaults, and table-column limits.
- Accepted GET_ROWS operations may emit one local metadata start and one
  settlement event when the existing handler settles. Keep operation outcome
  separate from ROWS delivery, preserve cancellation and identity gates, and
  contain observer failures. Host counters are local correlators, not OTel
  trace context; src/extension/observability/error-metadata.ts owns fixed error classification.
- Optional dataset detection settles with bounded terminal metadata for failure,
  deadline, cancellation, or disabled detection. It must not block Generic
  loading indefinitely or publish into a retired source/profile generation.
  Lifecycle failure logs accept fixed stages and allowed error metadata; raw
  exception messages and source content are excluded from Output and console.
- Collections is a separate user-owned metadata domain presented in the
  Sessions SPA left rail. The former upper native TreeView id
  `jsonlView.sourceDrop` is retired, with no registered handler or contributed
  business view. CRUD, archive and explicit membership change only the owned
  metadata database and never mutate Catalog rows or source bytes, authorize
  sources or start scans. By default, archive
  metadata does not filter Agent Sessions. The opt-in
  `jsonlView.sessionNavigator.hideArchivedCollectionSessions` setting hides
  currently linked archived session identities from that projection; collection
  changes refresh the projection without rescanning sources, and unavailable
  metadata leaves sessions visible.
  SPA Add Source and OS/Explorer URI drops remain independent intake actions;
  they never silently file a reference. Refresh and panel visibility stay
  independent of scan/poll ownership. Resolve reference labels from the current authorized
  catalog, redact unavailable sources and reuse the existing safe reveal chain.
  Empty collections and collection actions offer Add Existing Reference through
  that catalog and the shared metadata journal. Import, Add Source, collection
  management and session actions are discoverable from the SPA left rail.
  The native JsonlView Activity Bar container shows a single Agent Sessions
  welcome action that calls the existing Workbench command. Opening or hiding
  the native view changes its visibility only. Retained commands and the
  JsonlView editor-title entry route directly to the SPA. See ADR-086 and ADR-092.
  Seventeen deprecated navigation command IDs use the same active-editor or
  singleton Sessions route. Ignore all legacy arguments and never replay their
  former enable, refresh, sort, consent, picker, clipboard or collection actions.
  These hidden compatibility entries open Agent Sessions; current SPA controls
  require a fresh user choice. Disable and stale-data business IDs remain retired.
  An opened temporary preview settles the Import operation before any native
  Save As choice. Notifications do not block later imports or promise persistent
  history; Recent Previews is session-only recovery. Late choices after intake
  cancellation do not start a save. Collection filing remains explicit.
  Persist each accepted collection command with its original UUID, revision and
  payload in the shared SQLite pending table before applying it. Acceptance,
  effect/receipt and exact UUID/hash cleanup use separate immediate transactions;
  once a receipt returns, cleanup failure must retain that successful outcome,
  leave any pending record for recovery and never prompt a new mutation retry.
  Legacy Memento is only a read-only import source and must never be updated.
  Recover pending commands before new mutations; retain
  conflicting/corrupt pending state and refuse implicit rebasing or database reset.
  Migration DDL must pass the same owned-schema check after close and reopen.
  Entry aliases and session-local archive intent follow the durable anchor across
  links and explicit rebinds, including after the last unlink. Redact aliases
  whenever current source authorization is unavailable. Local archive never
  asserts provider state; lower Sessions changes only through the opt-in
  archive projection above. Rebind requires explicit
  target confirmation, current authorized identity and transactional CAS; refuse
  identity collisions without merging. Registered exact-file references use
  @file and the existing source-open gate. Schema v4 retains verified legacy
  backups, v3 attributes, legacy session ID acceptance and all receipt hashes/JSON.
  Conflicts remain readable; each host pauses new writes when its shared recovery
  check observes a conflict. The check is not a global acceptance barrier. Refresh
  retries without guaranteeing reconciliation. No new source intake or source-file writes
  follow from entry metadata. See ADR-073 and ADR-074.
  See ADR-064 and docs/designs/navigator-collections.md.
- Record Lineage defaults to a pure Webview projection over the accepted
  filtered/sorted result page, capped at 500 rows with zero automatic source
  reads or IPC. ADR-078 adds explicit one-flight lookup over one physical window:
  at most 500 records, 1 MiB of precharged content-read requests (including index
  work), and a 1.5 s cooperative deadline on the background FIFO. Only exact
  references issued by the currently delivered page or its published lookup
  results may start lookup; the Host derives the target from profile evidence.
  No client path, identifier needle or byte offset is accepted. Incomplete,
  ambiguous, cancelled, stale and unavailable work cannot issue a match.
  Lookup uniqueness and non-observation apply only to the checked window.
  Invalidate on page/source/profile changes; suppress superseded results.
  The rail may fold verified unbranched metadata into inspectable badges;
  the selected record stays visible. OTLP logs attach by explicit span context,
  never as causal parents. The former Graph workspace tab has
  no shipped Webview caller. The internal Graph Host protocol remains bounded
  by ADR-070/071 and must preserve its existing safeguards if reused.
- GET_GRAPH uses the background FIFO for physical records 0–99, independent of
  table filters, with 100-record/4-MiB/deadline budgets. Its observed-row port
  checks cancellation/deadline at dispatch and before each content read, rejects
  changed path/handle metadata using stat-only checks, and caps the sum of read
  request lengths across indexing, ref reconstruction and hydration at 4 MiB.
  Precharge each read and shorten its length before I/O; failed or short reads
  do not refund the allowance. Budget exhaustion is unavailable, never complete
  empty coverage. Preserve ordinary query snapshot checks and non-preemptive
  active I/O. Only exact provider
  evidence with unique same-context targets creates observed relations; no
  guessed or inferred edges. Host-issued exact current refs and graph request
  receipts gate reveal, and source/profile authorization is rechecked before
  publication and the existing rendered-row acknowledgement. Superseded reveal
  checks cannot invalidate a newer Graph publication. Source-unavailable
  states clear source content. A changed source during a queued Graph read is
  stale; budget or read failures stay unavailable and cannot issue references.
  The canvas owns overflow and the left rail owns
  discoverable actions. Cross-source edges require
  a separately supplied Host authorization context, current grants for all
  involved sources, and verified evidence bound to the owner source, generation,
  physical RecordRef and field paths. Input cannot grant permission. Projection
  kinds are bounded enums with a separate rawKind text value; metadata without
  a current Host RecordRef cannot reveal a physical record. Layout publication
  compares graph/snapshot/source/profile identity as well as request and viewport.
  See ADR-070/071/075; page-model or render-contract tests do not constitute
  installed Lineage UI acceptance.
- Session polling runs only for an active, visible SPA consumer while the VS
  Code window is focused, Navigator is enabled and an authorized source is
  eligible. Sessions commands and the JsonlView editor-title action reuse the
  exact active JsonlView editor or one independent editor-area workbench.
  Opening either SPA route does not enumerate sources, scan or refresh, and
  never opens or controls a native sidebar. The workbench's own visibility
  controls consumer attention; only panel disposal detaches it. Abort probes
  on loss of SPA-consumer eligibility and discard late results. Overlapping
  timer ticks share one active probe.
- Optional profile probes and each Insights scan slice use the engine's
  background FIFO; queued interaction wins at the next operation boundary.
  Keep Insights slices bounded by examined records, preserve global budgets
  and unknown-record coverage, and publish head detection once per unchanged
  generation before the index-complete tail pass. An active read is not
  preempted. Local read diagnostics are bounded metadata, never OS-cause proof
  or Webview payload. See ADR-065.
- Sessions SPA catalog rows use bounded query pages and explicit continuation
  state, separate from provider scan continuations. Bind each page to its
  source, generation, parent, sort, and lifecycle epoch; discard late reads
  after invalidation and keep title cursor comparison in SQLite's selected
  collation. No native business tree or visibility-triggered navigation is
  contributed or registered for Sessions. The passive native welcome entry
  only invokes the existing Workbench command.
- The Workbench left rail owns Workbench Import. Its default sidebar sits
  beside the retained reader and offers Add files, Add folder and Paste JSONL.
  The sidebar and expanded Import view share one draft and review. Picked or
  dropped local paths require explicit source authorization; content-only
  imports can become bounded temporary previews after review. Opening a text
  import uses the exact preview ID from its creation receipt.
  Leaving Import retires pending selection and ignores replies that no longer
  own the request. The standalone reader has a separate Import drawer that
  submits through Host intake. See ADR-086, ADR-087 and ADR-092.
- Pasted previews have a session-owned metadata-only index, a 20-preview cap,
  and temporary/saving/saved-copy states. Closing a tab preserves recovery in
  Recent Previews for this session; no restart recovery is promised. Save As
  copies exact UTF-8 bytes to a new local file with exclusive creation, never
  moves the temporary source, and never cleans the saved destination. Cleanup
  drains writes and removes only identity-unchanged owned temporary files.
  After the saved copy's open attempt settles, one optional native prompt owns
  Add as source, Add to Collection and Dismiss. Collection filing requires an
  explicit exact-file permission confirmation. Newly registered saved files
  remain metadata-only during automatic refresh and polling in this host session
  until an explicit Refresh/Add Source action or extension restart. If explicit
  Refresh admits a saved source during an active scan, queue one following
  pass; its waiters settle after that pass, subject to visibility, focus,
  enablement and disposal gates. Report
  retained source permission and possibly pending metadata separately from the
  already verified save; follow-up failure cannot undo it. See ADR-087.
  Navigator enablement is remembered separately from source permission;
  cancelling or opening Settings while disabled must not scan or create a catalog.
  Scan only explicitly configured sources; detected homes are candidates until
  separately authorized, and authorizing a source does not enable the Navigator.
  Explicit Add agent source uses Connect's existing browse continuation in both
  shells. After consent, that current user intent selects the Host-confirmed
  source, enables Sessions if needed, then refreshes and lists only that source.
  File, folder, paste and preview registration retain their independent lifetime.
  Source grants disclose and retain the Host-selected User or Workspace settings
  destination; a changed destination invalidates pending consent. These window
  settings use an explicit Workspace value when present, including empty arrays
  and false enablement, otherwise User. Source writes, removal and enablement
  keep their independently selected target through effective readback and raw
  same-layer compensation; never promote workspace roots into User settings.
  Detected SPA grants retain the Host-owned source identity, including a Codex
  metadata root. Revalidate it through consent and settings settlement; a split
  Codex root requires native consent for both roots. Webview fields never grant
  a metadata path, and stale consent uses the existing settings compensation.
  Gemini, OpenCode and AgentsView are explicit generic read-only source choices
  selected through environment roots or Add Source; never recursively scan a
  user's home directory for them.
- Insights results commit only against the current AnalysisIntent v1, including
  normalized query conditions, scope, monotonic intent revision, source identity,
  and the selected profile revision. Display columns remain independent.
- The mounted reader's Insights request hook owns intent issuance, automatic
  retry suppression, and cancellation on intent retirement or tab exit. Keep
  automatic issuance after protocol subscription and the preceding read effects.
- Insights first paint is independent of dataset row projection hydration: render
  the aggregate toolbar and its loading/empty/error state as soon as the current
  query is readable; dataset-specific cards may hydrate or fail in a separate
  bounded status region and must not block the aggregate view.
- Do not silently drop blank, malformed, oversized, unknown, or uncorrelated
  records.
- Do not execute source content, arbitrary JavaScript, or concatenated SQL.
- Side-agent diagnostics are fixed-schema host events only; never invoke a
  command derived from diagnostic data or forward notification/source bodies.
- Keep Webview CSP, nonce, resource roots, and message validation in force.
- Native failures degrade to the portable scanner and never make unchecked
  offsets or unbounded memory trusted.
- The optional CDP query observation tap is development-only and enabled only
  when JSONLVIEW_CDP_QUERY_TAP is exactly 1. It projects a fixed allowlist of
  GET_ROWS metadata into memory with bounded, non-blocking delivery; false,
  rejected, thrown, timed-out, or overflowing delivery closes the tap and
  invalidates the observation without affecting the query. It must not enter
  the Webview protocol or persist raw events. Host and Webview timings are
  separate clocks and require an isolated synthetic VS Code host before they
  can support a performance claim. The paired click/query metric is temporal
  co-occurrence only and does not prove causation. See ADR-055.

## Architecture and Parallel Work

## V2 Architecture Rule Entrypoints

The reviewed architecture inputs are translated into product-owned, evidence-
gated rules rather than loaded at runtime. Read these entrypoints before a
cross-plane change:

- [V2 architecture roadmap](docs/architecture-v2-roadmap.md): four-plane
  topology, delivery stages, hypotheses, and rollback boundaries.
- [Rust native engineering rules](docs/rust-engineering-rules.md): bounded
  `native/jsonl-core/` ownership, typed failures, offset invariants, and
  accelerator promotion gates.
- [Local MCP and audit plan](docs/mcp-local-plan.md): read-only MCP, audit/OTel
  separation, redaction, budgets, and staged mutation phases.
- [ADR-051 plane boundaries](docs/decisions/051-v2-plane-boundaries-and-engineering-gates.md):
  accepted source-authority and evidence rules for V2 evolution.
- [ADR-054 bounded forward-page read window](docs/decisions/054-bounded-forward-page-read-window.md):
  query-local read-ahead limits, eligibility, differential tests, and the
  outstanding representative-workload gate.

The Vault design notes are read-only research inputs. Do not add their paths,
raw bodies, screenshots, or private evidence to the product runtime or package.
Do not promote claims such as zero-copy, 120 FPS, Roaring indexes, PieceTree,
DuckDB, ONNX, or source mutation without the gates in these documents.

The Webview uses feature-first slices. The Extension Host uses
ports-and-adapters. Provider adapters are vertical slices over shared record,
presentation, and transport contracts. Avoid a global services bucket and
avoid premature package or workspace splitting until an independently
buildable boundary and consumer contract exist.

The Webview stylesheet entry is a fixed cascade contract: it imports the
tokens, scrollbars, base, layout, app-shell, studio-workspaces, collection-rows,
workspace-header, record-query, page-waterfall, waterfall-table, query-studio,
views, record-lineage, document-graph, insights-transition, source-intake,
operations-console and accessibility modules in that order. page-waterfall
owns controlled chart presentation; waterfall-table owns only visual range
marks on the existing virtual rows. CSS migrations move complete
top-level blocks and keep source-intake bridge status separate from the
  editor-area Import canvas's inline stylesheet.
Transient Insights states may add a separately ordered stylesheet module; keep
the existing views.css content immutable, register the import in this cascade,
and update the stylesheet architecture hash test with the module.

Within the Webview, keep App.tsx as the composition root, put record-query
policies in features/record-query, provider-specific event projections in
providers, and interaction lifecycles in focused hooks when they own cleanup
and keyboard/pointer behavior. Keep reducer orchestration and provider
arbitration at their current owners; extract pure policies without moving
transaction boundaries or adding a second store or speculative registry.
The App's Studio workspaces give Sessions, Collections, Previews and Document
independent center tabs. Resource sidebars show contextual navigation from
existing bounded state; retain one Sessions tree, one reader and one Query
controller. Hidden panels are inert, and zero-size measurements cannot replace
physical reading anchors, measured columns or preferred Inspector width.
The native JsonlView App and singleton Studio share the version-1 workspace-tab
presentation model: ordered `opened` routes, `pinned` routes and `active` route
or null. Each owner filters restored routes through its own available set;
restoration preserves a valid empty list. Pinned tabs stay at the front and
survive single and bulk close. Close and reopen change presentation while
retaining drafts and pending state; existing Host lifecycle and authority
checks still apply. Reopen selects a route without replaying a file open,
authorization, source action or mutation. Keep the left command entries
available when all workspace tabs are closed.
The left Navigator owns its visibility and saved open preference independently
of the right workspace. Activating, closing or falling back between right
workspaces, including a null active route, must not hide the Navigator or
replace its tree instance. Preserve its page, disclosure, selection, scroll
and preferred width through those transitions; restore its saved state
independently of the right workspace on reload.
New native-editor resolution and a newer observed native-editor activation
select Document and close the left pane once per activation. Explicit resource
and Sessions navigation intents retain their own presentation and precedence.
Sessions entry can reopen the left pane. Persistent Studio session changes keep
its existing left-pane state. Background messages and READY handshakes preserve
the chosen workspace and left preference. Do not infer an Explorer-only origin
or promise a new event when the same editor is already active. See ADR-093.
The private native activation stamp carries version 1, the resolved view's
UUIDv4 and a positive safe-integer revision. Consume only a newer stamp for
that view and retain it in its own `studioNativeDocumentActivation` state.
HTML seeding and READY redelivery do not create another activation; background
OPENED, source updates, focus and reconstruction preserve the chosen workspace.
This stamp selects Document and closes the native left pane once; authorization
and physical reveal keep their existing owners. Same-seed reconstruction restores
the saved left preference. An unseeded Host keeps existing restoration behavior.
See docs/designs/studio-workspace-tabs.md for view-local locators, replay,
64 KiB own-view import-draft restoration and cross-document privacy boundaries.
In the native document App, Query Studio docks in the left pane alongside the
reader. Docking and floating keep the same editor and draft. Run selects the
Table view when the request starts, and results update in the reader without
changing workspace focus. Opening and closing leave the submitted query intact.
When the Query workspace closes, its tab owner returns focus to a
visible successor tab or the left command rail in an empty layout. Never
restore focus to a hidden or closed workspace's grid or trigger. Non-workspace
dialogs retain their existing focus-restoration behavior.
The Studio Run capsule uses the current rows pending state and the existing
query cancellation path. Pending Escape cancels; idle Escape closes. Guard
submissions with the protocol client's synchronous rows ownership as well as
rendered availability, and keep the native action button mounted across
Run/Cancel changes so pinned Studio focus remains stable. Keep the status live
region separate from the cancel button, respect reduced motion, and do not
invent scan progress or stronger Host cancellation guarantees.
Field-filter and column-chooser glyph changes preserve their existing native
disclosure, accessible names, field/type tree and selection behavior.
WorkspaceSurface extracts only the existing workspace body JSX and typed render
inputs. App composes reducer/state, the protocol subscription, the query
controller, page hydration effects, viewport ownership and transaction callbacks.
The record Inspector is non-modal at every width; narrow overlay geometry
does not add a backdrop, background inertness, a focus trap or opening autofocus.
DetailDrawer opts into the shared focus hook's non-modal close return, scoped
to the current document/generation. Restore an eligible invoker or current
workspace fallback only while focus belongs to the closing Inspector; preserve
focus moved to external controls and discard old-source invokers. Optional
modal consumers retain their separate containment lifecycle. See ADR-019.
The Inspector stays open during reader and workspace pointer interactions.
Explicit close controls and the scoped Escape shortcut dismiss it.

The MCP navigation capability remains disabled by default, while the separate
Rust query adapter is available only through an explicit command or a client
launch of the packaged stdio server. Source IDs are resolved by the host and
all tool output is bounded. Staged mutation is similarly opt-in only after the
setting, workspace trust, source authorization, and explicit user gesture gates
are all satisfied.
The native `McpManager` remains dormant until that explicit diagnostic action;
it supports `2026-07-28` with `2025-11-25` and `2025-06-18` compatibility
fallbacks while leaving transport ownership to the host.

ACP integration supports explicit local ACP v1 stdio profiles. A single
legacy `jsonlView.acp.command` configuration maps to one profile; multiple
profiles require a native user selection for each explicit diagnostic send.
Every profile records its execution target separately from protocol and
transport. The ACP session manager uses the workspace runtime process factory;
only `local` is enabled until remote process context and lifecycle acceptance
are complete. The current manager is not ACP v2 compatible. MCP 2026-07-28 per-request
metadata and the SDK v1 legacy initialize handshake are independent compatibility
paths and require separate probes. Runtime targets and transports are separate:
local, WSL2 or SSH process placement does not change an ACP/MCP protocol, and
catalog metadata never activates executables or grants credentials. Plugin
entries stay pinned, disabled metadata and skills stay instruction content.
The optional bridge is only an authenticated private JSON-RPC tunnel; it must
not claim `/mcp`, ACP or MCP compatibility until their real lifecycle probes
pass. See ADR-080 and `docs/mcp-local-plan.md`.

ACP session close updates protocol state synchronously and returns a bounded
process-tree settlement promise. Callers replacing a session or deactivating
the extension must await settlement before declaring shutdown complete;
`outcome=unknown` remains explicit evidence rather than a successful cleanup
claim. Optional external side-agent dispatch is outside the shutdown wait, and
late completion cannot emit UI, clipboard, or Output effects.

The additive trajectory slice and spine adapter preserves the physical query
contract. Strict semantic predicates retain unknown actor/error values; source
handles and paths are rechecked before publication, and actual reads including
profile detection and cold continuation reconstruction consume one budget.
Cursors are locators, never grants. Modern stdio requests carry their own MCP
version metadata; legacy initialization stays separate. See ADR-066. An active
read remains non-preemptive, and a bounded warm locator cache does not promise
arbitrary cold continuation performance.

Writable team lanes use separate Git worktrees and branches. Workers edit only
their assigned subtree and tests. Workers are not alone in the repository;
they must preserve unrelated changes and must not reset, clean, or rewrite
another lane.

## Development, Runtime, and Evidence

`pnpm check:contract` enforces selected control-flow rules on explicit source
paths in `scripts/check-engineering-contract.mjs`. Expand the checked pairs
when their existing findings have been resolved. An empty `catch` block and a
direct string match on `.message` are syntactic checks. Keep effect-boundary
cleanup, machine error codes, and user-facing diagnostics explicit.

Development commands, CI workflows, tests, and ADRs live in this product
checkout. Runtime code must not load reports, fixtures, screenshots, local
editor settings, or generated evidence. Evidence may be linked by immutable
revision or receipt identifier, but documentation must not copy machine-local
paths, private conversation bodies, credentials, or raw operational logs.

Product visual design is registered in `docs/designs/`. The accepted theme
baseline remains separate from the proposed V3 work in
`docs/designs/v3-unified-studio.md` and ADR-088. That proposal assigns isolated
material contracts and HostRuntime adapter modules; it does not activate new
wire, storage, standalone Web or App ownership. Its 272px drawer direction
requires revised prototype review before UI implementation.
The accepted theme
baseline is `docs/designs/theme-adaptation.md`; `src/webview/` owns its runtime
implementation and focused interaction tests, while product maintainers own
the document lifecycle. Update the design in the same change when semantic
token roles, selection/focus behavior, scrollbar visibility, responsive
affordances, or host-theme ownership changes. Run `pnpm check:agent-spec` and
`pnpm check:docs-index` for documentation-only changes; implementation changes
also use the mandatory commands below. Design documents must remain free of
harness paths, private transcripts, credentials, and generated screenshots.
The harness may retain review variants as external evidence, but the product
must not load them at runtime.

After writing or changing product Markdown (`.md`), run
`pnpm check:docs-mermaid -- path/to/file.md` for the touched files. CI runs
`pnpm check:docs-mermaid` across the repository, including archived documents.
In Mermaid sequence message text, escape literal semicolons as `#59;`.
The guard checks syntax, not visual parity with GitHub.

## Completion Levels

Report the highest completion level reached:

- L1: compile, format, and focused tests pass.
- L2: contract, negative, cancellation, and failure cases pass.
- L3: real VS Code host, Webview, or integration behavior observed.
- L4: representative performance, compatibility, and resource evidence exists.
- L5: packaged artifact, provenance, authorization, and remote readback pass.

## Decision Records

Durable cross-cutting choices live in docs/decisions/. Each record keeps
pressure, invariant, owner, alternatives, probe, decision, evidence, boundary,
revisit trigger, and rollback visible. Volatile measurements and release
readbacks remain external evidence; the product records only the claim,
revision, boundary, and how to reproduce it.

When an ADR becomes stale, supersede it explicitly; do not silently rewrite a
historical decision. Use pnpm check:contract and pnpm check:agent-spec to
verify the project contract and instruction ownership.
