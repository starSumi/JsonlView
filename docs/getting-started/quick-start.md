---
id: "quick-start"
path: "docs/getting-started/quick-start.md"
title: "Quick Start Guide"
kind: "guide"
status: "active"
owner: "product"
tags: ["tutorial", "getting-started", "quick-start"]
evidence: []
revisit: "when the core user workflow changes"
rollback: "archive this guide if the workflow is superseded"
---
# Quick Start Guide

Open a local JSONL file, search for a record, and inspect its details.

## Install

Use desktop VS Code 1.136.0 or later. In Extensions, search for **JsonlView Data Studio**. The listing identifiers are `Sumi-Sophia.jsonlview-data-studio` on Visual Studio Marketplace and `Sumi-Sophia.jsonl-view` on Open VSX. See [Install](../../README.md#install).

## Open a file

If you need sample data, save these lines in `sample-events.jsonl`.

```jsonl
{"timestamp":"2024-01-15T10:00:00Z","level":"info","message":"Application started","service":"api-gateway"}
{"timestamp":"2024-01-15T10:00:05Z","level":"info","message":"Database connection established","service":"api-gateway","db":"postgres"}
{"timestamp":"2024-01-15T10:00:10Z","level":"warn","message":"High memory usage detected","service":"worker","memory_mb":1024}
{"timestamp":"2024-01-15T10:00:15Z","level":"error","message":"Failed to process request","service":"api-gateway","error":"timeout","duration_ms":5000}
{"timestamp":"2024-01-15T10:00:20Z","level":"info","message":"Request completed successfully","service":"api-gateway","duration_ms":250}
```

Open the file and run **JsonlView: Open as Data Studio** from the Command Palette. If the file opens in a text editor, use **Reopen Editor With** and choose **JsonlView Data Studio**.

## Search and inspect records

1. On **Table**, enter `timeout` in **Search records** and press Enter. The sample has one matching record.
2. Select the matching row and open **Tree** for parsed JSON, **Raw** then **Source** for the original text, or **Bytes** for the physical record range.
3. Use **Clear search** to remove the search term. Use **Field filters** or **Filters** for field conditions such as `level` equals `error`.

With a reader open, you can also open Query Studio from the left rail (**Query** in the standalone reader or **Query Studio** in the Workbench). Select **Text**, enter `timeout` in **Search current records**, and select **Run query**.

To try a template, switch to **Query DSL**, choose **Errors**, replace its text
value with `timeout`, and select **Run query**. This builds `text("timeout")`
without requiring you to edit the syntax. For an exact `level` match on this
sample, use **Field filters** on Table rather than a template.

Search is case-insensitive. Search and field filters combine in a bounded scan. Check the coverage when results are marked partial.

## Follow an append-only log

Enable **Follow** in the reader header to refresh the tail after verified appends. For a rewrite or other source change, use **Rebuild** when prompted. Keep Follow off when you want to control when the reader rebuilds.

## Next steps

- [Import Source](../features/import-source.md) to choose a source or paste JSONL.
- [Raw export](../../README.md#source-entry) to save the selected record, a physical range, or matches from the last delivered query as a separate file.
- [Frequently asked questions](../troubleshooting/faq.md) for formats, queries, and source access.
- [Settings reference](../configuration/settings-reference.md) for hydration and page limits.
