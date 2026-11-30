---
id: "faq"
path: "docs/troubleshooting/faq.md"
title: "Frequently Asked Questions"
kind: "guide"
status: "active"
owner: "product"
tags: ["faq", "troubleshooting", "common-questions"]
evidence: []
revisit: "when new common questions emerge from user feedback"
rollback: "archive outdated questions as features change"
---
# Frequently Asked Questions

## Files and formats

### What files can I open?

JsonlView reads file-backed `.jsonl` and `.ndjson` with one JSON value per physical line. An array on a line is one record. Ordinary multiline JSON documents, compressed JSONL, and virtual filesystems are outside this boundary. See [Format and profile boundaries](../format-and-profile-boundaries.md#current-jsonl-contract).

If the input is compressed, decompress it to a separate local `.jsonl` or
`.ndjson` file before opening it. If a supported file opens in the text editor,
follow [Open a file](../getting-started/quick-start.md#open-a-file) to reopen it in Data Studio.

### What happens when a file has malformed records?

The reader keeps malformed rows inspectable. A query predicate skips malformed, blank, oversized, or invalid UTF-8 records and reports partial coverage. Paste import validates each line before creating a preview. See [Paste JSONL](../features/import-source.md#paste-jsonl).

### Where can I see the original record?

Select the row and open **Raw**, then **Source**, in the detail drawer to inspect the source text.
If it is truncated, use **Show full record** when available. The **Bytes** view shows
the physical record range. If a JSON object repeats a key, **Tree** shows only
its last value; use **Raw** → **Source** to inspect every occurrence.

## Search and Follow

### How do I search or filter records?

With a reader open, open Query Studio from the left rail (**Query** in the standalone reader or **Query Studio** in the Workbench). Select **Text**, enter a term in **Search current records**, and select **Run query** or press Enter in the field.

On **Table**, you can also type in **Search records** and press Enter. Search is case-insensitive. Use **Field filters** or **Filters** to add a field condition. Search and conditions run together over the current file within scan limits. See [Quick Start](../getting-started/quick-start.md#search-and-inspect-records).

### Why are results partial?

The reader limits the work it does to return a page. A scan can hit a work limit or encounter records it cannot inspect. Check the reported coverage before drawing a conclusion about the whole file. See [Bounded query semantics](../format-and-profile-boundaries.md#bounded-query-semantics).

### Does Follow handle rewrites?

**Follow** updates the tail after a verified append. Truncation, replacement, and deletion are handled as separate source changes. If the reader prompts for **Rebuild**, use that action to refresh the source. See [Active writers and Follow](../format-and-profile-boundaries.md#active-writers-and-follow).

### Can I edit the original file in the reader?

The reader is for read-only inspection. Use **Save As** to keep a temporary preview as a separate file. See [Import Source](../features/import-source.md).

### Which results does matching raw export use?

Matching raw export uses the most recently delivered query, not an unsubmitted
draft. It scans beyond the visible page and writes matching records in physical
source order, regardless of table sort. If the scan reaches a limit, it fails
without publishing a partial file. See [Raw export limits and retry](../../README.md#source-entry).

## Profiles and sessions

### What does a profile change?

A profile adds semantic fields and labels for inspection while preserving the record. JsonlView can suggest a profile from bounded samples, and the reader offers a **Profile** selector. See [Semantic profiles](../format-and-profile-boundaries.md#semantic-profiles).

### Does enabling Agent Sessions grant access to sources?

Agent Sessions is opt-in. JsonlView can detect source candidates, and scanning requires a separate source grant. To withdraw a grant, use **Remove source** from the source row's actions. See [Source authorization](../features/import-source.md#source-authorization).

## Settings and troubleshooting

### Where are the page and record limits configured?

Search for `jsonlView` in VS Code Settings. Page size defaults to 100 rows. Record and page hydration have independent limits. See [Settings reference](../configuration/settings-reference.md#hydration-limits).

### Where are logs and integration settings?

Run **JsonlView: Show Output Log** from the Command Palette. See the settings
reference for [metrics](../configuration/settings-reference.md#observability)
and [ACP](../configuration/settings-reference.md#acp-integration), and
[External Read-Only MCP](../../README.md#external-read-only-mcp) for MCP setup.

When reporting a problem, share a redacted error summary or a synthetic file
that reproduces it rather than an original session or a full output log.
