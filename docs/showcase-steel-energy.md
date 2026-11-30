---
id: "showcase-steel-energy"
path: "docs/showcase-steel-energy.md"
title: "Steel Energy Dataset Use Case"
kind: "guide"
status: "active"
owner: "product"
tags: ["showcase", "datasets", "generic-dataset", "energy", "provenance"]
evidence: []
revisit: "when combined runtime qualification or a current-host capture is reviewed"
rollback: "remove the steel guide, links and reviewed asset directory, then regenerate docs/index.json"
---
# Steel Energy Dataset Use Case

Compare electricity measurements with weekday and load labels in a real
steel-plant dataset. The [reviewed JSONL specimen](assets/datasets/steel-energy/steel-first-672.numeric.jsonl)
contains the first 672 data records from UCI Steel Industry Energy Consumption
in their original source order.

**Status:** this exact specimen passed offline source, value and type review.
The Dataset Table walkthrough under Generic JSONL was first reviewed against
local combined source revision `6e06031fda9c04b39df83310414047ab3c0f1ca8`.
These steps describe source prepared for 0.2.12. Neither the earlier walkthrough
review nor the specimen checks qualify that candidate. Relative links to source
files follow this guide's revision. Combined runtime qualification, a
current-host screenshot and publication remain pending.

## Open the specimen and inspect a loaded page

1. Save the linked JSONL file locally and open it in the candidate. In **Table**,
   select the **Dataset** profile. If you start in **Generic JSONL**, choose
   **Dataset Table** to switch to the same profile. Generic JSONL itself does
   not enable column analysis.
2. In **Columns**, leave only `Usage_kWh` checked among source record fields.
   Inspect its column-header microchart with **Dataset Overview** collapsed,
   then expand the overview to see the larger card and its numeric count,
   minimum, mean and maximum. Collapsing the overview leaves the header
   microchart visible.
   Six measured fields are JSON numbers and `NSM` is a JSON integer, so seven
   source fields can contribute numeric observations.
3. Read the examined and loaded record counts separately before comparing
   results. Column analysis examines at most **256 records per accepted page**,
   across at most **32 source columns**. The expanded overview displays at most
   four distribution cards; use **Columns** to narrow the comparison to four or
   fewer fields. If the page exceeds the row budget, only its first 256 records
   are examined and coverage is partial. These are page observations, not totals
   for the 672-record file; another page is separate.
4. In **Columns**, keep `Usage_kWh` and check `Load_Type`, `WeekStatus` and
   `Day_of_week`, leaving other source record fields unchecked. Expand
   **Dataset Overview** again if needed. When it offers a category action
   labelled **exact**, use that action to filter its original field/value, such as `Maximum_Load` or
   `Weekend`. Exact actions require complete source values and paths;
   estimated or label-only categories remain observations. `Maximum_Load`
   first appears at source record 137; `Weekend` starts at record 481. Load
   an examined page containing those records before looking for the category.
5. Select a record and compare Tree and Raw with its source fields. The
   appended `_source.record_1based` identifies its original CSV data record,
   excluding the header. `_source.csv_sha256` identifies the full original CSV.

The [live page analyzer](../src/webview/dataset-column-analysis.ts) and
[live category UI](../src/webview/widgets/insights-panel/dataset-column-overview.tsx)
are based on reviewed source revisions
`48a099347265c4da0b9f19b55600b39636fcaa57` and
`6d4242701c457c59a3c47777cab4afee83e2cd0c`, respectively. Those implementations
were cherry-picked into the combined source; these original revisions are not
its Git ancestors. The earlier source checks do not establish fresh combined
runtime results, actual host projection, displayed columns or a current-host
screenshot. No current-host image accompanies this guide.

## What the complete specimen contains

These are counts of the bundled 672-record file, not expected totals for any
one analyzed page:

| Source field | Values in the specimen |
| --- | --- |
| `Day_of_week` | Monday through Sunday, 96 records each |
| `WeekStatus` | `Weekday`: 480; `Weekend`: 192 |
| `Load_Type` | `Light_Load`: 448; `Medium_Load`: 128; `Maximum_Load`: 96 |

The source date labels span 2018-01-01 through 2018-01-07. Source record 95
contains `01/01/2018 23:45`, followed by record 96 with
`01/01/2018 00:00`. The same reversal occurs at records 192, 288, 384, 480,
576 and 672. All seven reversals are preserved. Inspect source order; this
selection does not establish a monotonic seven-day timeline.

The source timezone is unspecified. The header `CO2(tCO2)` conflicts with the
catalog's `ppm` unit, so the physical CO2 unit remains unresolved. No timezone,
timestamp repair or unit conversion was added.

## Source and transformations

Sathishkumar V E, Changsun Shin and Yongyun Cho (2021),
**Steel Industry Energy Consumption**, UCI Machine Learning Repository,
[DOI: 10.24432/C52G8C](https://doi.org/10.24432/C52G8C),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode).
See the [attribution and modification notice](assets/datasets/steel-energy/ATTRIBUTION.txt)
and [compact source manifest](assets/datasets/steel-energy/source.json) for
the exact official ZIP, CSV member, hashes and conversions.

The asset manifest is preserved from the offline specimen review. Its
`product_status` revisions and pending flags describe that earlier review
snapshot. The walkthrough's source review and remaining runtime and host checks
are described above.

The full source has 35,040 CSV data records. This specimen keeps records 1–672
without sorting or sampling across disjoint ranges. Original field names are
unchanged. The six measured fields use their original numeric spellings as
finite JSON numbers; `NSM` retains integer tokens. `date`, `WeekStatus`, `Day_of_week` and
`Load_Type` retain their original strings. `_source` is added provenance,
separate from the measurements.

All 4,704 numeric tokens compare exactly with their original CSV values using
`Decimal`. JavaScript's shortest-decimal round-trips also compare equally;
summary arithmetic still follows JavaScript floating-point behavior.
Independent reconstruction produced identical JSONL bytes. Offline review
covers the source selection, conversions and framing. Combined runtime
qualification, current-host capture and publication remain pending.

| Specimen | Value |
| --- | --- |
| File | `steel-first-672.numeric.jsonl` |
| Records | 672 |
| Bytes | 292,190 |
| SHA-256 | `bca03db5ac15a6382e36e4c8d4097f0fdbf4ea086b2f6d68ad97b32f41a366e4` |

[Back to Showcase](showcase.md) · [Product documentation](README.md)
