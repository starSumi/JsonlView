---
id: "promotion-runbook"
path: "docs/promotion-runbook.md"
title: "Promotion Runbook"
kind: "guide"
status: "active"
owner: "product"
tags: ["promotion","release","rollback"]
evidence: []
revisit: "when a public distribution target changes"
rollback: "revert the runbook change and retain the old gate"
---
# Promotion Runbook

This runbook keeps a reviewed update synchronized without turning a file save
into an irreversible public publish. The product checkout is the build source;
the companion `JsonlView-harness` checkout retains release evidence. Generated
manifests and candidates belong outside the product checkout.

## Sequence

1. Put the release change on its own branch, open a pull request, and require
   the repository checks before merging to `main`. Freeze the reviewed merge
   commit, build the native addon once, and pass that exact
   external `--native` candidate to both `package:vsix:candidate` and
   `package:npm`. Build the production JavaScript/CSS once into an external
   directory and pass that same `--dist` to both commands. Keep the full native
   provenance, exact npm `.tgz`, and both archive manifests beside the external
   artifacts. A
   second native or bundle build is a different release candidate even when
   behavior appears unchanged.
2. Package one VSIX per declared target from `config/release-targets.json`:

   ```powershell
   node scripts/package-vsix-candidate.mjs --target open-vsx <shared-inputs> --out <open-vsx.vsix>
   node scripts/package-vsix-candidate.mjs --target marketplace <shared-inputs> --out <marketplace.vsix>
   node scripts/verify-vsix-targets.mjs `
     --open-vsx <open-vsx.vsix> `
     --marketplace <marketplace.vsix> `
     --out <external>\vsix-pair.json
   ```

   Open VSX keeps `Sumi-Sophia.jsonl-view`; Marketplace uses
   `Sumi-Sophia.jsonlview-data-studio`. The verifier must prove that every
   non-identity entry is byte-for-byte equal. Never patch either archive by
   hand.
3. Before installing either candidate, retain the prior target-specific VSIX,
   its SHA-256, provenance, and local-sync receipt. Keep rollback readback
   separate from the failed candidate's installation evidence.

   Accept both registry candidates sequentially. Install the exact Open VSX
   candidate, retain its local-sync manifest, then explicitly uninstall or
   disable it before installing the Marketplace candidate and retaining a
   second manifest. Restore the Open VSX candidate as the final local state for
   an Open VSX-managed workstation. Never enable both IDs together.

   Install each exact candidate into the portable VS Code installation
   (the `--vsix` path must be the same file later supplied to the release gate):

   ```powershell
   pnpm sync:local -- --target <open-vsx|marketplace> --version <version> --vsix <candidate.vsix> --install
   ```

   For an isolated default-profile instance, also pass explicit absolute
   `--code`, `--user-data-dir`, and `--extensions-dir` paths from that instance.
   Both directories must already exist. Do not use a portable-data override or
   infer the paths from the workspace name. Scoped CLI and bundle readback are
   installation evidence, not proof that the selected editor window reloaded.

   Read back the extension id, version, path, and bundle digests. Reload the
   affected VS Code window; `reloadRequired` is not proof that the window has
   reloaded.

   For an isolated production host, attach its v2 JSON receipt with
   `--reload-receipt` when running the promotion planner. The plan records the
   receipt digest and isolated scope. Protected delivery still requires its
   active-window readback.
4. Run the full preflight once for each VSIX target. Each run must consume the
   same persisted pair report and name the other target's exact VSIX:

   ```powershell
   pnpm release:preflight -- `
     --public `
     --approved-npm-name @sumi-labs/jsonl-view `
     --vsix-target <open-vsx|marketplace> `
     --vsix-pair-report <external>\vsix-pair.json `
     --paired-vsix-artifact <other-target.vsix> `
     --provenance <full-native-report.json> `
     --npm-manifest <npm.provenance.json> `
     --npm-candidate <npm-staging-directory> `
     --npm-tarball <exact-candidate.tgz> `
     --vsix-manifest <selected-vsix.provenance.json> `
     --vsix-artifact <selected-target.vsix> `
     --out <external>\preflight-<target>.json
   ```

   A dirty, private, unlicensed, misidentified, pair-mismatched, or unproven
   candidate stops here.
5. Generate one read-only plan per VSIX target, pairing it with that target's
   retained local-sync manifest. It never invokes a registry,
   GitHub, VS Code, or shell publication command:

   ```powershell
   node scripts/promotion-plan.mjs `
     --preflight <preflight.json> `
     --local-manifest <local-sync.json> `
     --vsix-manifest <vsix.provenance.json> `
     --npm-manifest <npm.provenance.json> `
     --out <external>\promotion\promotion-<version>.json
   ```

   `--local-reloaded` remains available for read-only operator planning; it
   cannot authorize protected publication. Each protected plan needs an
   installed manifest and exact-target reload evidence: either
   `reloadEvidence: "manifest"` with actual `activeWindowReloaded: true`, or
   `reloadEvidence: "isolated-receipt"` produced by adding
   `--reload-receipt <sanitized-v2-receipt.json>`. The latter keeps the
   installer flag unchanged and replaces raw window IDs with per-receipt opaque
   IDs before carrying the receipt and its compact JSON SHA-256 in the approval
   envelope. The protected workflow verifies it
   again against the hosted preflight and VSIX manifest for that target.
   Without host readback for both targets, stop; do not edit an installer
   receipt or substitute an operator assertion.
6. Join the two green plans before any target is authorized. This proves they
   came from the same exact VSIX pair rather than two independently valid but
   incompatible pairs:

   ```powershell
   pnpm promotion:join -- `
     --open-vsx <promotion-open-vsx.json> `
     --marketplace <promotion-marketplace.json> `
     --out <external>\promotion-join-<version>.json
   ```

   The join report must say `readyForPromotion: true` and expose one shared
   `pairSha256`.
7. For manual and Actions publication, require the same frozen source revision,
   candidate manifests and archive digests, both reviewed target plans and host
   readbacks, and successful join from steps 5 and 6. For either delivery method,
   independently review the approval record containing both unmodified plans
   and the join. Record explicit authorization for each target against the
   digest of that record before any public write. Keep the approval, frozen
   evidence, and target readback together in the promotion record.

   With that authorization, publish the exact frozen
   candidate to GitHub, publish the exact npm tarball
   (`npm publish <candidate.tgz> --registry=https://registry.npmjs.org --access public`)
   rather than repacking its directory, and publish each exact VSIX only to its
   bound registry. The protected Marketplace job requires verified Marketplace
   trusted publishing configuration and uses OIDC only. For a separately
   authorized manual handoff, give the publisher owner only the exact
   `Sumi-Sophia.jsonlview-data-studio-<version>.vsix` and SHA-256. Never hand
   off the Open VSX VSIX or treat an OIDC failure as manual authorization. Record
   each target as `pending`, `published`, `readback`, or `failed`; never collapse
   them into one success. Read back the exact version on every registry and
   compare the registry artifact's SHA-256 with the bytes of that target's
   frozen candidate: Open VSX must list the exact version before its VSIX is
   downloaded, and npm must return the exact `<name>@<version>` tarball from
   `npm pack` against `https://registry.npmjs.org`. Treat any missing version,
   failed download, or digest mismatch as a failed promotion. A successful npm
   publish does not prove GitHub or Open VSX changed.

   For Actions delivery, first dispatch **Publish extensions** with `prepare`
   on the reviewed `main` revision. From that successful run, download
   `jsonlview-extension-release-<run-id>-<attempt>`. Review its two preflights
   and use its original VSIXs and manifests for steps 5 and 6 above, testing
   the two extension identities separately. Keep that artifact; do not rerun
   its preparation attempt after approval.

   For Actions, pass the approval as `release_approval`, one compact UTF-8 JSON
   string with the unmodified `openVsx` and `marketplace` plan objects,
   `promotionJoin`, and `candidateRun` (for example
   `{"id":"123456789","attempt":1}`) to identify the preparation run. Independently
   review the entire envelope and pass its SHA-256 as `release_approval_sha256`
   (hash the exact input without BOM or trailing newline). Dispatch inputs are
   not a secret channel; use only sanitized receipts. The hash binds bytes,
   not approver identity or protected-environment authorization.

   Before commissioning or dispatching protected publication or promotion jobs,
   independently verify the target's GitHub environment: `extension-publish`
   for Open VSX, `marketplace-publish` for Marketplace, or `npm-publish` for npm.
   Read back deployment restrictions and required approvals; stop if the
   environment is missing or its intended protections cannot be verified. For
   Marketplace, pre-create `marketplace-publish` with only the `main` deployment
   branch (no tags), required reviewers, self-review disabled, and administrator
   bypass disabled. Verify the Marketplace policy matches `starSumi/JsonlView`,
   `extension-publish.yml`, and `marketplace-publish`, and that no broader
   Marketplace policy also matches Open VSX. Only then set
   `MARKETPLACE_PUBLISH_READY=true` in the Marketplace GitHub environment, never
   at repository or organization scope. Record these readbacks with the release
   evidence. Branch rules on `main` and the readiness variable do not establish
   the deployment protections. Do not change the Open VSX registration.

   Dispatch **Publish extensions** with `commission` and those two inputs at
   the same `main` SHA. It downloads the exact named artifact and checks both
   preflights, both host readbacks and all three archive digests without any
   registry permissions or writes. It retains `commission-proof.json` in
   `jsonlview-release-commission-<run-id>-<attempt>`. After a green commissioning
   run and separate target authorization, dispatch `open-vsx`, `marketplace`,
   or npm `publish` with the same inputs plus `commission_run_id`. Each job
   requires a successful official commission at its own SHA and matches the
   receipt's approval digest, candidate run ID/attempt, and commission run
   ID/attempt. It verifies and consumes the original archive, never a rebuild.
   Missing or expired evidence and any identity mismatch block delivery.

   npm `promote` takes the prior successful official publication `evidence_run_id`
   at the same main SHA. It selects that attempt's own artifact, requires exact
   byte-match publication evidence, revalidates the exact commission recorded
   by that publication, and downloads and hashes the exact version from npm
   again before changing a dist-tag. The write uses the explicitly verified
   npm CLI `11.21.0` with GitHub OIDC, not a token fallback. Before dispatch,
   a package maintainer must independently verify **Allow npm dist-tag** on
   the matching npm trusted publisher; publish permission alone is not enough.
   Legacy or expired receipts, missing readback, and unsupported tag
   authorization block the operation. A readback
   failure after a registry write is not rollback: inspect the registry before
   retrying or applying the target-specific rollback below.
8. Read back the Git tag and release assets, confirm GitHub's `/releases/latest`
   points to the new version, and verify the repository sidebar after an
   anonymous hard refresh. Retain each sanitized `*-artifact-readback.json`
   with the corresponding candidate manifests, frozen artifacts, and run
   identity in the release evidence archive. The workflow artifacts retain this
   evidence for 30 days; export it to the harness release-evidence archive
   before expiry and preserve the workflow run and artifact names in the
   promotion record. The audit JSON records target, version, byte counts,
   SHA-256 values, and registry source only; it must not contain credentials,
   local paths, or environment dumps.

The two extension IDs share commands, settings, and `jsonlView.editor`; they are
not supported as a co-install. When changing registry source, disable or
uninstall the old ID before installing the other. A co-install test is a failure
mode check, not a supported configuration.

## Restore an archived VSIX locally

Before an authorized restore, compare the archived VSIX's SHA-256 with its
frozen receipt. Confirm its target and version, and stop if compatibility with
the existing local state is unknown. If the registry identity changes, disable
or uninstall the currently installed identity before restoring the other one.
Use the archived bytes without repacking:

```text
pnpm sync:local -- --target TARGET --version VERSION --vsix ARCHIVED_VSIX --manifest NEW_RECEIPT --install
```

Use `open-vsx` or `marketplace` for `TARGET` and a new receipt path outside the
checkout. Read back the installed ID, version, path, and bundle digests. Then
reload the exact VS Code window and verify the running extension's execution
identity against the archived evidence before checking restored behavior
separately. A `reloadRequired` flag or installation receipt alone does not prove
that the archived build is active. Retain the rollback readback separately
alongside the original archive receipt and failed candidate evidence.

This restores only the extension package. It does not roll back grants, private
SQLite catalogs, or recovery journals. Follow each storage owner's recovery
contract and stop if the older build cannot safely read the current state.
Public registries require separate authorized recovery.

## Safety boundary

`promotion-plan.mjs` is intentionally a plan/gate, not a publisher. It refuses
source or candidate drift and emits no credentials or absolute checkout paths.
The local sync command is the only routine write to the developer machine.
Public promotion remains an explicit operator or protected-CI action because
the targets have independent authentication, rollback, and readback semantics.
The Marketplace-specific command and state machine are documented in
[`docs/marketplace-publishing.md`](marketplace-publishing.md).

Never push a release directly to an unprotected `main`. Never run a public
command from a dirty development checkout, and never place
`.env`, `.npmrc`, tokens, or generated candidates in this repository.
