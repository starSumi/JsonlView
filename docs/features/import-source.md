---
id: "import-source"
path: "docs/features/import-source.md"
title: "Import Source Guide"
kind: "guide"
status: "active"
owner: "product"
tags: ["features", "import", "source-entry", "workflow"]
evidence: []
revisit: "when the import workflow or authorization flow changes"
rollback: "archive if the Import Source interface is replaced"
---
# Import Source Guide

Import opens local JSONL or NDJSON sources for inspection. These instructions describe the controls in this source revision. Available actions depend on the view.

## Open a file or folder

In VS Code, open **Agent Sessions** from the Activity Bar and choose **Open Agent Sessions Workbench**. Select **Import** in the Workbench's left rail to open the **Import Source** sidebar. Use **Expand import workspace** to switch to the larger layout and **Collapse to import sidebar** to return.

In either layout, **Add files** accepts up to 32 files per selection and **Add folder** accepts one folder. Review the proposed read-only source and settings scope, then select **Authorize source** to register it in Agent Sessions. A drop with a local path also goes through source authorization. A contents-only drop of one JSONL or NDJSON file follows the temporary-preview flow. In the expanded workspace, review the check results and select **Open temporary preview**. In the sidebar, a successful check opens the preview directly.

For an existing local file, you can also open it in VS Code and run **JsonlView: Open as Data Studio**. The standalone reader's **Import** panel uses **Choose files** or **Choose folder** when available and accepts one selection at a time. For a new source, review the proposed path and select **Authorize source** in Sessions. A file selection can resume to the preview after confirmation.

## Paste JSONL

The sidebar and expanded workspace share the same draft. Switching layouts
does not discard what you typed.

- **Workbench sidebar.** Select **Paste JSONL**, enter your text, and select **Preview draft**. A successful check opens the temporary preview.
- **Expanded Import workspace.** Enter your text and select **Check draft**. This only validates the draft: it creates no preview and grants no access. Review the record count, byte count, and sample under **Ready to preview**, then select **Open temporary preview**. See [ADR-087](../decisions/087-save-as-collection-onboarding.md) for retry behavior.
- **Standalone reader.** Use **Import**, enter text in **Paste JSONL**, and select **Open pasted JSONL**.

Paste and contents-only drops accept up to 1 MiB of UTF-8 and 10,000 records.
Each line must contain a valid JSON value; an optional final newline is accepted.
If the check identifies a blank or malformed line, correct the indicated line
and check again. For a larger input already on disk, open the local file instead.

## Reopen or keep a preview

Reopen paste and contents-only drop previews from **Recent previews** in the
Workbench. If creation succeeded but opening failed, retry opening that preview
or select it from the list instead of submitting the draft again.

JsonlView keeps up to 20 temporary previews for the current VS Code session.
Use **Save As** to keep a separate file that survives the session. Saving the
copy does not register it as a source or add it to a Collection.

## Source authorization

JsonlView's extension host validates the local file or folder and manages the source grant. Confirmation records the source in `jsonlView.sessionNavigator.sources` at the user or workspace scope shown in the prompt. Selecting a path and authorizing it are separate actions.

To withdraw authorization in Sessions, open the source row's **Source actions** menu, select **Remove source**, and confirm **Remove authorized source?**. JsonlView invalidates its access to that source, removes the configured entry, and saves an exclusion so a detected default stays removed. The original files stay on disk. MCP session access has its own grant and revoke controls.

## Related guides

- [Quick Start](../getting-started/quick-start.md)
- [Agent Sessions settings](../configuration/settings-reference.md#agent-sessions)
- [Format and profile boundaries](../format-and-profile-boundaries.md)
