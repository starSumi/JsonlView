---
id: "v31-studio-mcp"
path: "docs/designs/v31-studio-mcp.md"
title: "V3.1 Studio MCP Actions and Observation"
kind: "design"
status: "active"
owner: "product"
tags: ["app-shell", "mcp", "authorization", "operations", "accessibility"]
evidence: ["source:src/webview/features/app-shell", "source:src/extension/mcp/register-session-tools.ts", "source:src/extension/document-controller.ts", "decision:091-session-catalog-and-mcp-operations"]
revisit: "when adding an MCP transport, changing the primary Studio surface or qualifying another runtime platform"
rollback: "remove the additive Studio MCP bridge and actions; stop the Host owner to revoke grants; retain reader, materials, Navigator and provider files"
---
# V3.1 Studio MCP Actions and Observation

> Workspace composition is now defined by
> [Studio Resource Workspaces](studio-workspace-tabs.md). MCP retains these
> action and observation owners in its independent center workspace.

The existing three-area Studio is the primary product surface. The left command
rail and controlled drawer, adaptive reader center and right record detail retain
their current owners. The former native Navigator views were removed during the
SPA migration. Retained navigation commands open Agent Sessions in the SPA; no
native Navigator view is registered.
The metadata adapter's platform qualification remains separate from UI availability;
see [ADR-091](../decisions/091-session-catalog-and-mcp-operations.md).

## Left-side actions

Agent Sessions keeps its source, provider, sort, refresh and continuation controls
and direct-open session titles. Registering or browsing a source does not grant MCP
metadata, title or content access.

The original V3.1 composition called the combined surface **MCP & diagnostics**.
The current workspace split names the access and observation surface **MCP
Operations** and keeps **Reader diagnostics** separate; see
[Studio Resource Workspaces](studio-workspace-tabs.md). The Host resolves
configured source identity and owns the picker and confirmation. The Webview
sends fixed actions. Opening or refreshing the workspace reads only bounded
in-memory observations. Switching to Agent Sessions or another workspace stops
observation requests while explicit Host actions can finish. The native Show MCP
Operations and Refresh MCP Operations commands both open the current MCP
Operations workspace. The Host reports external client-owned stdio as outside
its ownership.

The current reader client and typed DocumentController route carry fixed MCP
requests and guarded snapshots. Request, document, generation, epoch and exact
cancellation ownership apply before side effects and publication. Event detail is
bound to its snapshot revision; a gap or eviction requires resynchronization.
Observation fields never contain source paths, prompts, arbitrary error text or
tool bodies. The ring, page and freshness bounds remain 500 events, 100 projected
events and 15 seconds.

## Layout and interaction acceptance

Left drawer and right detail independently collapse and reopen. Selection, reader
identity, query draft, pending query and docked/floating placement survive these
changes. The center uses the existing grid and detail clamp/overlay rules across
wide and narrow viewports. New controls use Host theme tokens and visible keyboard
focus; they do not take over Query or record-detail Escape ownership.

Existing internal navigation and one global JSONL drop owner remain in charge.
Local file/URI drops open the authorized original; pathless bytes use existing
bounded UTF-8 intake. No MCP drop listener, filesystem reader, query controller or
material store is added. A session title continues to open its real reader, while
MCP permissions and sanitized event inspection stay separate actions.

Source/unit checks, browser DOM checks, real Host IPC, exact artifact installation,
window reload and rendered readback are separate evidence levels. Real acceptance
uses synthetic sources with native sidebar closed, both pane controls, direct-open,
query draft preservation and supported path/pathless drop cases. A previous native
Operations panel or backend-only package pass cannot establish this SPA acceptance.
