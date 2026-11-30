---
id: "decisions-index"
path: "docs/decisions/README.md"
title: "JsonlView Decisions"
kind: "index"
status: "active"
owner: "product"
tags: ["architecture","decisions","documentation"]
evidence: []
revisit: "when the decision record topology changes"
rollback: "restore the previous decision index"
---
# JsonlView Decisions

These records capture durable engineering choices for the product. They are
not an evidence store and do not make a validation workspace, private source
tree, screenshot collection, or release readback a runtime dependency.

## Ownership and Evidence

| Surface | Owner | Allowed in a decision record |
| --- | --- | --- |
| Product runtime and public contract | JsonlView source checkout | source paths, invariants, compatibility and rollback rules |
| Product CI and build policy | Product repository | commands, workflow gates, reproducible inputs, failure policy |
| Validation evidence | External validation workspace | immutable receipt ID, revision, digest, workload and reproduction command |
| Public assets | Product repository after review | approved redacted asset and its public purpose |
| Incident material | External validation workspace | raw logs, screenshots, timelines, private paths, and postmortem instances |

Evidence references are navigation aids. They must include a receipt ID or
public URL, source revision, digest or artifact identity, and measurement
boundary. A local machine path is never an evidence contract.

## Diátaxis placement

ADR files belong to the **Explanation** quadrant: they preserve architectural
context, trade-offs, invariants, evidence boundaries, revisit triggers, and
rollback rules. They are not tutorials, task recipes, or protocol reference
manuals. Use `docs/README.md` to enter through the
appropriate Tutorial, How-to, Reference, or Explanation route before opening
a decision record.

## Domain navigation

Use these verified domain anchors for a focused first pass. Links target each
record's actual heading. The complete chronological list below remains the
unfragmented ADR inventory checked by `pnpm check:docs-index`.

| Domain | Entry points |
| --- | --- |
| Core engine and physical framing | [ADR-001](001-format-profile-boundary.md#adr-001-format-and-profile-boundary), [ADR-003](003-native-acceleration.md#adr-003-native-acceleration), [ADR-040](040-native-scanner-measurement-boundary.md#adr-040-native-scanner-measurement-boundary), [ADR-054](054-bounded-forward-page-read-window.md#adr-054-bounded-forward-page-read-window) |
| Presentation and Webview | [ADR-004](004-webview-rendering.md#adr-004-webview-rendering-and-bounded-detail), [ADR-019](019-webview-query-and-keyboard-ownership.md#webview-query-ownership-and-keyboard-interaction), [ADR-045](045-table-query-and-column-ownership.md#adr-045-table-query-and-column-ownership), [ADR-048](048-bounded-conversation-and-dataset-scenes.md#adr-048-bounded-conversation-and-dataset-scenes), [ADR-090](090-fixed-session-and-detail-rails.md#adr-090-fixed-session-and-detail-rails) |
| Catalog, persistence, and storage | [ADR-011](011-runtime-topology-and-refactor-shape.md#adr-011-runtime-topology-and-refactor-shape), [ADR-029](029-opt-in-session-navigator-treeview.md#adr-029-opt-in-session-navigator-treeview-and-local-catalog), [ADR-032](032-bounded-session-pagination.md#adr-032-bounded-session-pagination-and-source-state-continuations), [ADR-050](050-navigator-catalog-metadata-plane.md#adr-050-navigator-catalog-metadata-plane), [ADR-062](062-catalog-versioned-persistence-contract.md#adr-062-catalog-versioned-persistence-contract), [ADR-089](089-material-history-storage-and-recovery.md#adr-089-material-history-storage-and-recovery), [ADR-092](092-sessions-spa-and-activitybar-lifecycle.md#adr-092-sessions-spa-and-activitybar-lifecycle) |
| Protocols, distribution, and agent interfaces | [ADR-005](005-release-provenance.md#adr-005-release-provenance), [ADR-008](008-promotion-synchronization.md#adr-008-promotion-synchronization), [ADR-037](037-mcp-july-2026-compatibility-boundary.md#adr-037-mcp-july-2026-compatibility-boundary), [ADR-041](041-typed-rpc-and-ports-adapters-slices.md#adr-041-typed-rpc-and-ports-adapters-slices), [ADR-049](049-shared-protocol-wire-registry.md#adr-049-shared-protocol-wire-registry), [ADR-052](052-rust-query-mcp-acp-boundary.md#adr-052-rust-query-mcp-and-acp-boundary), [ADR-080](080-agent-integration-adapters.md#adr-080-agent-integration-adapters-and-execution-targets), [ADR-084](084-private-mcp-cli-and-protocol-owner.md#adr-084-private-mcp-cli-and-canonical-protocol-owner) |

These anchors are a reading aid only. They do not change ADR ownership, status,
causal history, or the generated `docs/index.json` projection.

## Reading order

Read these before changing a shared boundary:

1. [ADR-001 format and profile boundary](001-format-profile-boundary.md)
2. [ADR-002 generations and follow handoff](002-generations-and-follow.md)
3. [ADR-003 native acceleration](003-native-acceleration.md)
4. [ADR-004 Webview rendering](004-webview-rendering.md)
5. [ADR-005 release provenance](005-release-provenance.md)
6. [ADR-006 Claude surface strategies](006-claude-surface-strategies.md)
7. [ADR-007 source-backed format discovery](007-source-backed-format-discovery.md)
8. [ADR-008 promotion synchronization](008-promotion-synchronization.md)
9. [ADR-009 automatic update boundary](009-automatic-update-boundary.md)
10. [ADR-010 development toolchain baseline](010-toolchain-baseline.md)
11. [ADR-011 runtime topology and refactor shape](011-runtime-topology-and-refactor-shape.md)
12. [ADR-012 registry extension identities](012-registry-extension-identities.md)
13. [ADR-013 bounded mixed-code highlighting](013-bounded-mixed-code-highlighting.md)
14. [ADR-014 large module boundary governance](014-large-module-boundary-governance.md)
15. [ADR-015 curated release-note CI guard](015-changelog-ci-guard.md)
16. [ADR-016 OTLP metrics and columnar format gates](016-otlp-metrics-and-columnar-format-gates.md)
17. [ADR-017 physical order paging](017-physical-order-paging.md)
18. [ADR-018 accepted Webview snapshot identity](018-accepted-webview-snapshot-identity.md)
19. [ADR-019 Webview query and keyboard ownership](019-webview-query-and-keyboard-ownership.md)
20. [ADR-020 read-only indexing status strip](020-read-only-indexing-status-strip.md)
21. [ADR-021 explicit row-order toggle](021-explicit-row-order-toggle.md)
22. [ADR-022 read-only agent-history adapter roadmap](022-read-only-agent-history-adapter-roadmap.md)
23. [ADR-023 keyless target-separated publication](023-keyless-target-separated-publication.md)
24. [ADR-023 native build reproducibility (historical duplicate ID)](023-native-build-reproducibility.md)
25. [ADR-024 VSIX archive reproducibility](024-vsix-archive-reproducibility.md)
26. [ADR-025 staged mutation and local MCP](025-experimental-staged-mutation-and-local-mcp.md)
27. [ADR-026 opt-in read-only navigation prototype](026-read-only-navigation-prototype.md)
28. [ADR-027 synthetic provider index contract](027-synthetic-provider-index-contract.md)
29. [ADR-028 staged mutation benchmark](028-staged-mutation-benchmark.md)
30. [ADR-029 opt-in Session Navigator TreeView](029-opt-in-session-navigator-treeview.md)
31. [ADR-030 provider-native Session Navigator contract](030-provider-native-session-navigator-contract.md)
32. [ADR-031 session loading and source intake](031-session-navigator-intake-and-loading.md)
33. [ADR-032 bounded session pagination](032-bounded-session-pagination.md)
34. [ADR-033 bounded Webview diagnostics](033-bounded-webview-diagnostics.md)
35. [ADR-034 opt-in OTLP observability boundary](034-opt-in-otlp-observability.md)
36. [ADR-035 runtime-bounded decomposition and toolchain ownership](035-architecture-decomposition-and-toolchain-ownership.md)
37. [ADR-036 pi coding agent adapter](036-pi-coding-agent-adapter.md)
38. [ADR-037 MCP July 2026 compatibility boundary](037-mcp-july-2026-compatibility-boundary.md)
39. [ADR-038 Claude tool-result presentation](038-claude-tool-result-presentation.md)
40. [ADR-039 architecture evolution slices](039-architecture-evolution-slices.md)
41. [ADR-040 native scanner measurement boundary](040-native-scanner-measurement-boundary.md)
42. [ADR-041 typed RPC and ports-adapters slices](041-typed-rpc-and-ports-adapters-slices.md)
43. [ADR-042 documentation ownership and external evidence](042-documentation-ownership-and-external-evidence.md)
44. [ADR-043 core closure and evidence-gated evolution](043-core-closure-and-evidence-gated-evolution.md)
45. [ADR-044 data format ecosystem and conversion boundary](044-data-format-ecosystem-boundary.md)
46. [ADR-045 table query and column ownership](045-table-query-and-column-ownership.md)
47. [ADR-046 Insights analysis intent and scope](046-insights-analysis-intent-and-scope.md)
48. [ADR-047 execution identity and request correlation](047-execution-identity-and-request-correlation.md)
49. [ADR-048 bounded conversation and dataset scenes](048-bounded-conversation-and-dataset-scenes.md)
50. [ADR-049 shared protocol wire registry](049-shared-protocol-wire-registry.md)
51. [ADR-050 Navigator catalog metadata plane](050-navigator-catalog-metadata-plane.md)
52. [ADR-051 V2 plane boundaries and engineering gates](051-v2-plane-boundaries-and-engineering-gates.md)
53. [ADR-052 Rust query, MCP, and ACP boundary](052-rust-query-mcp-acp-boundary.md)
54. [ADR-053 Kimi KAP server journal adapter](053-kimi-kap-server-journal-adapter.md)
55. [ADR-054 bounded forward-page read window](054-bounded-forward-page-read-window.md)
56. [ADR-055 development query observation tap](055-development-query-observation-tap.md)
57. [ADR-056 modern language and compiler gates](056-modern-language-and-compiler-gates.md)
58. [ADR-057 module review budget and hotspot governance](057-module-review-budget-and-hotspot-governance.md)
59. [ADR-058 priority scheduling for background index slices](058-priority-background-index-slices.md)
60. [ADR-059 Webview style attribute CSP boundary](059-webview-style-attribute-csp-boundary.md)
61. [ADR-060 shared query anchor and Treemap metadata](060-shared-query-anchor-and-treemap-metadata.md)
62. [ADR-061 virtualized list accessibility semantics](061-virtualized-list-a11y-semantics.md)
63. [ADR-062 catalog versioned persistence contract](062-catalog-versioned-persistence-contract.md)
64. [ADR-063 bounded MCP stdio work and cooperative cancellation](063-bounded-mcp-stdio-work.md)
65. [ADR-064 independent Collections metadata board](064-independent-collections-board.md)
66. [ADR-065 opportunistic session work and read diagnostics](065-opportunistic-session-work-and-read-diagnostics.md)
67. [ADR-066 bounded trajectory query contract](066-bounded-trajectory-query-contract.md)
68. [ADR-067 correlated internal reveal and DOM confirmation](067-correlated-internal-reveal.md)
69. [ADR-068 bounded read-only record text](068-bounded-read-only-record-text.md)
70. [ADR-069 bounded raw source export](069-bounded-raw-source-export.md)
71. [ADR-070 Graph authorization and snapshot identity](070-graph-authorization-and-snapshot-identity.md)
72. [ADR-071 current document Graph hierarchy and reveal](071-current-document-graph-hierarchy-and-reveal.md)
73. [ADR-072 scoped raw export and durable recovery](072-scoped-raw-export-recovery.md)
74. [ADR-073 Collections entry metadata](073-collections-entry-metadata.md)
75. [ADR-074 shared Collections command journal](074-collections-shared-journal.md)
76. [ADR-075 Detail Drawer page-local Lineage](075-detail-drawer-page-local-lineage.md)
77. [ADR-076 Source intake stage and explicit actions](076-source-intake-stage.md)
78. [ADR-078 Lineage rail and explicit bounded lookup](078-lineage-rail-and-explicit-bounded-lookup.md)
79. [ADR-079 ACP and MCP stream lifecycle](079-acp-mcp-stream-lifecycle.md)
80. [ADR-080 Agent integration adapters and execution targets](080-agent-integration-adapters.md)
81. [ADR-081 Public artifact documentation allowlists](081-public-artifact-documentation-allowlists.md)
82. [ADR-082 Collection archive visibility](082-collection-archive-visibility.md)
83. [ADR-083 Navigator owners, surfaces and schema review](083-navigator-owners-surfaces-and-schema-review.md)
84. [ADR-084 Private MCP CLI and canonical protocol owner](084-private-mcp-cli-and-protocol-owner.md)
85. [ADR-085 Collections reference entrypoint and intake separation](085-collections-reference-entrypoint.md)
86. [ADR-086 Import canvas and Collections toolbar entrypoint](086-import-canvas-and-toolbar-entrypoint.md)
87. [ADR-087 Save As and Collection onboarding](087-save-as-collection-onboarding.md)
88. [ADR-088 V3 Studio Host and Material Boundaries (proposed)](088-v3-studio-host-and-material-boundaries.md)
89. [ADR-089 Material History Storage and Recovery](089-material-history-storage-and-recovery.md)
90. [ADR-090 Fixed Session and Detail Rails](090-fixed-session-and-detail-rails.md)
91. [ADR-091 Bounded Session Catalog and MCP Operations](091-session-catalog-and-mcp-operations.md)
92. [ADR-092 Sessions SPA and Activity Bar Lifecycle](092-sessions-spa-and-activitybar-lifecycle.md)
93. [ADR-093 Persistent Studio and Reader Attachments](093-persistent-studio-reader-attachments.md)

ADR-023 is intentionally retained for two historical decisions. The mapping
is recorded in config/docs-index.json and is checked by pnpm check:docs-index.
New or modified records must use a unique standard ADR-NNN heading and a
matching filename/link.

ADR-092 supersedes only ADR-090's no-active-JsonlView routing fallback. ADR-090
continues to own the fixed Sessions and Detail rails and their layout behavior.
ADR-093 supersedes ADR-092's concrete-session reader routing and reader/context
lifetime. Sessions navigation keeps active-SPA reuse and its standalone
fallback; the shared Navigator, independent grants and native file identity
remain in force.

[ADR-094: Bounded Query and Operations Workbenches](094-bounded-query-and-operations-workbenches.md)
adds owner-bound explicit Query Run and safe, explicit Configuration inspection
through the existing request owners. Integrated and Host acceptance remain
separate evidence requirements.

Every ADR uses the same front matter fields and keeps its decision body focused
on pressure, invariant, owner, alternatives, probe, decision, evidence,
boundary, revisit trigger, and rollback. The generated `docs/index.json` is the
only lookup projection; the Markdown file remains authoritative.
