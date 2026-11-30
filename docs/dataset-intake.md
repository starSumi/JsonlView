---
id: "dataset-intake"
path: "docs/dataset-intake.md"
title: "Dataset Intake Tools"
kind: "guide"
status: "active"
owner: "product"
tags: ["datasets", "jsonl", "provenance"]
evidence: []
revisit: "when intake formats or source authority change"
rollback: "remove the README link and checkout tools, then regenerate docs/index.json"
---
# Dataset Intake Tools

Prepare local JSONL for inspection in JsonlView. These tools run from a source checkout,
not inside the extension. They do not change the supported editor formats or grant access
to files. Use Python 3.11+; only Parquet conversion needs the DuckDB executable on PATH.

| Task | Command |
| --- | --- |
| List public Hub files and the current commit | `python scripts/jlv_intake.py scout Intel/orca_dpo_pairs` |
| Download a pinned JSONL sample | `python scripts/jlv_intake.py fetch Intel/orca_dpo_pairs 624952e3f420ae18d88b31977ee2ea436c833abb orca_rlhf.jsonl intake-orca --format jsonl --name dpo_preference_demo.jsonl` |
| Convert a local CSV | `python scripts/jlv_intake.py convert input.csv intake-csv --format csv` |
| Run the pinned BFCL, DPO, Alpaca and UltraChat recipes | `python scripts/jlv_intake.py batch scripts/jlv-intake-recipes.json intake-batch` |
| Validate UTF-8 and JSON framing | `python scripts/jlv_intake.py lint intake-orca/dpo_preference_demo.jsonl` |
| Print an attribution line for copying | `python scripts/jlv_intake.py cite intake-orca/ATTRIBUTION.json dpo_preference_demo.jsonl` |
| Create a separate synthetic failure fixture | `python scripts/jlv_intake.py faults intake-orca/dpo_preference_demo.jsonl problems.synthetic.jsonl` |

For a notebook workflow, open [Dataset Intake Notebook](../scripts/jlv-intake.ipynb).
For Hub discovery in an MCP client, use its Hugging Face catalog tools first, then
pin a revision in the intake CLI. Use [JsonlView's read-only MCP](../README.md#external-read-only-mcp)
only after opening or separately authorizing the local JSONL. No shared bucket,
MCP client setup, or release-time download is required. Use `HTTPS_PROXY` if your
network requires an HTTP proxy; do not place credentials in a recipe.

## Output and provenance

- `jsonl` retains complete source lines byte-for-byte, including CRLF and any missing final newline.
- A single gzip, Zstandard, or ZIP payload is decoded into a temporary directory. Zstandard
  requires Python 3.14+. ZIP entry paths are not extracted.
- `array`, `csv`, and `parquet` produce derived JSONL, not original bytes. CSV converts
  unambiguous JSON number and boolean spellings; use a typed format when inference is not acceptable.
- Each output directory contains `ATTRIBUTION.json`: input and output hashes, source identity,
  method, format, and counts. Review upstream data cards and record applicable licensing before reuse.
- The tool downloads a bounded complete shard, not an HTTP range slice. Limits are 96 MiB per input,
  2 MiB per validated physical line, and up to 10,000 requested rows per file. `lint` stops at the first
  bad row and reports its ordinal and byte offset without printing record contents.
- The `faults` command deliberately produces an invalid row and a line over 1 MiB in a separate file.
  Never treat this output as an upstream specimen or publish it as source data.

Open the resulting `.jsonl` or `.ndjson` in VS Code. Profile detection and rendering
are separate product checks. If you do not need the generated run, remove that output
directory; the input and the extension configuration do not need to be restored.
