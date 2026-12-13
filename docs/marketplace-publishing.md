---
id: "marketplace-publishing"
path: "docs/marketplace-publishing.md"
title: "Visual Studio Marketplace publication"
kind: "guide"
status: "active"
owner: "product"
tags: ["marketplace","provenance","release"]
evidence: []
revisit: "when the marketplace publication contract changes"
rollback: "stop promotion and use the prior release runbook"
---
# Visual Studio Marketplace publication

The Marketplace adapter is a guarded promotion boundary for the exact VSIX
that already passed the public release preflight. It is read-only by default,
uses the official `@vscode/vsce` publisher API for a write, and queries the
Marketplace public gallery for readback.

## Read-only plan and readback

Keep the VSIX, provenance, preflight, and reports outside the product
checkout. A plan never publishes:

```powershell
pnpm marketplace:publish -- `
  --vsix <external>\Sumi-Sophia.jsonlview-data-studio-<version>.vsix `
  --provenance <external>\vsix.provenance.json `
  --preflight <external>\preflight-marketplace.json `
  --out <external>\marketplace-plan.json
```

The plan inspects the archive identity and SHA-256 and verifies any supplied
provenance and preflight. Plans without both evidence files or against another
Gallery URL are `diagnostic` without making a Gallery request; they are not
eligible for authorization. Release-ready plans query the official extension
gallery. If the exact version is
already present, it reports `already-present` and does not republish it. The
gallery can prove public identity and version presence, but not the digest of
the uploaded VSIX; retain the local archive and provenance for that proof.
The report path must be outside the product tree, cannot pass through a link
or junction, cannot overlap any input, and must not already exist. A report
write failure prints its result to the terminal without replacing evidence.

## Separately authorized manual handoff

Before handing off the VSIX, verify the frozen release evidence and record
explicit Marketplace authorization against the approval record's digest. See
[Promotion Runbook, step 7](promotion-runbook.md#sequence).

The product release operator prepares the Marketplace-specific VSIX and its
provenance. The publisher owner uploads it from
https://marketplace.visualstudio.com/manage/publishers/sumi-sophia using
**New extension > Visual Studio Code**, or the existing extension's update
action. Select only the VSIX whose embedded ID is
`Sumi-Sophia.jsonlview-data-studio`. The Open VSX VSIX has a different
ID (`Sumi-Sophia.jsonl-view`) and must not be uploaded here. After the
upload, the operator reads back the exact Marketplace version; a successful
upload screen alone does not prove the public listing has updated.

## Protected workflow publication

The `publish-marketplace` job in `extension-publish.yml` runs on `main` in
the protected `extension-publish` environment and requires separate Marketplace
authorization for the exact approved archive. Before enabling this lane, the
publisher owner must configure and verify the **Marketplace Trusted Publishing**
policy for publisher `Sumi-Sophia` and repository `starSumi/JsonlView`:

- **Workflow:** `extension-publish.yml` (filename only, without `.github/workflows/`).
- **Environment:** `extension-publish` (required; do not leave it unrestricted).

The Marketplace policy's **Environment** must match the protected GitHub Actions
environment, but it is a separate setting on the Marketplace. Repository code
does not establish either external setting. Before merging the environment change,
configure the `open-vsx-publish` GitHub environment and register it with the Open VSX
trusted publisher for `extension-publish.yml`. Verify this binding, then retire the
Open VSX binding for `extension-publish` before enabling Marketplace readiness.

After independently verifying both external settings, set the non-secret GitHub
environment variable `MARKETPLACE_PUBLISH_READY` to `true` only in
`extension-publish`. Do not define it at repository or organization scope.
The job stops before checkout and publication if the value is missing or wrong.
This is an operator readiness signal, not proof that protection rules or the
Marketplace policy are configured or still in force. See
[Promotion Runbook, step 7](promotion-runbook.md#sequence).

The job grants `id-token: write` and invokes the adapter with `--publish --oidc`.
The pinned `@vscode/vsce` API uses `publishVSIX` with `oidc: true` to exchange
a GitHub Actions token for a Marketplace session credential. There is no PAT
mode or fallback. A failed exchange stops the write; the adapter keeps only a
generic failure and public readback, not the upstream response. The read-only
plan and public gallery queries need no publishing credentials.

The adapter refuses a missing or stale preflight,
identity mismatch, digest mismatch, dirty candidate, or missing confirmation.
`--out` is required for a write. Before contacting the publisher, the adapter
exclusively creates the external report and flushes an attempted-write record.
If the report cannot be reserved, no upload starts. Use a trusted external
directory that other processes cannot replace during publication.
For a write, both the Gallery readback and `@vscode/vsce` upload must target
`https://marketplace.visualstudio.com`; a stale `VSCE_MARKETPLACE_URL` is
rejected even if `--marketplace-url` is explicitly official. A different
`--marketplace-url` is rejected before publication. The adapter
passes the exact archive to `@vscode/vsce` and does not hand-roll an upload
request.

## Failure and recovery states

- `ready-for-authorization`: official read-only plan with matching provenance
  and preflight; no write occurs.
- `diagnostic`: archive/evidence inspection without a Gallery query when
  evidence is incomplete or the URL is custom; not eligible for authorization.
- `already-present`: the exact public version exists, but its digest is
  unverified; do not blindly replace it.
- `version-visible-unverified`: an upload was attempted and the public version
  is visible, but the registry artifact digest still requires comparison with
  the frozen candidate. `ok` remains false; do not automatically retry.
- `ambiguous`: a write failed, or upload returned but Gallery readback failed
  or could not find the version; the retained report records `writeAttempted`
  and, when upload returned, `writeReturned`. Stop and inspect the report and
  public gallery before taking any action.
- `blocked`: a precondition or credential/confirmation gate failed.

There is no automatic retry after a write error and no automatic unpublish.
If the final report update fails or the process stops during an upload, the
report may be incomplete. Treat the outcome as unknown and inspect the public
Gallery before retrying; the adapter prints any available final state to the
terminal.
`ok: true` only means that the read-only plan is eligible for authorization;
it never claims publication or a verified remote artifact.
Marketplace, Open VSX, npm, and GitHub remain independent promotion targets;
success on one target is not evidence that another target changed.

## Identity and secret boundary

`Sumi-Sophia.jsonlview-data-studio` is pinned in the release contract.
`--publisher`, `--extension-name`, and mismatching identity environment
overrides are rejected. Changing the public identity requires a separately
reviewed migration, not a publication-time flag.
The workflow does not inject `VSCE_PAT`, and the adapter does not read it.
Do not put credentials, generated VSIX files, or evidence reports in this
repository. An OIDC failure is not authorization for manual upload.
