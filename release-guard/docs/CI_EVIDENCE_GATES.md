# Evidence gates (separated)

| Gate / Check name | Tool / Job | When | Fixtures OK? | Means release approved? |
|-------------------|------------|------|--------------|-------------------------|
| **STRUCTURAL_GUARD_VALIDATION** | RunCiGate.ps1 | **pull_request** (base `release/consignment-hosting-restore-consolidated`, **no path filter**) + **workflow_dispatch** | Yes | **No** |
| STRUCTURAL_GUARD_PUSH_DIAGNOSTIC | RunCiGate.ps1 | **push** only (distinct name) | Yes | **No** — never use as merge required check |
| FLUTTER_CHECKOUT_REGRESSION | RunFlutterCheckoutGate.ps1 | diagnostic on PR/push; hard on dispatch | Source + real tests | **No** (SKIP≠PASS) |
| PRODUCTION_ARTIFACT_VALIDATION | RunProductionArtifactGate.ps1 | diagnostic on PR/push; hard on dispatch | **Rejected** | **No** |
| **RELEASE_STATUS_REPORT** | EvaluateReleaseAuthorization.ps1 | **PR / push only** | N/A | **Never** — SUCCESS = report only; always `PRODUCTION_RELEASE_READY=false` |
| **PRODUCTION_RELEASE_READY** | EvaluateReleaseAuthorization.ps1 | **workflow_dispatch only** | **Rejected** | Job **FAIL** if blocked; SUCCESS only when all gates PASS + explicit auth. **Still not a deploy.** |

## Required check (merge into protected release base)

```
REQUIRED_CHECK_NAME=STRUCTURAL_GUARD_VALIDATION
REQUIRED_CHECK_SOURCE=github-actions
REQUIRED_CHECK_EVENT=pull_request
TARGET_BRANCH=release/consignment-hosting-restore-consolidated
```

- Runs on **every** PR targeting the base branch (Flutter-only, docs-only, finance-only, release-guard, etc.).
- **No** `continue-on-error` on this job.
- SUCCESS only when `RunCiGate.ps1` exits 0; missing script ⇒ FAILURE.
- **Do not require for merge:** `STRUCTURAL_GUARD_PUSH_DIAGNOSTIC`, `FLUTTER_CHECKOUT_REGRESSION`, `PRODUCTION_ARTIFACT_VALIDATION`, `RELEASE_STATUS_REPORT`, `PRODUCTION_RELEASE_READY`, `Vercel`, Hosting publish placeholder.

## Ruleset bootstrap (do not apply in this task)

1. Land workflow hardening on PR head (so `STRUCTURAL_GUARD_VALIDATION` already appears on PR #54).
2. Optionally merge #54 **before** enabling protection if admin prefers zero chicken-egg risk; or enable ruleset while check is already green on the open PR.
3. Create repository ruleset / branch protection on `release/consignment-hosting-restore-consolidated`:
   - Require PR
   - Required check: `STRUCTURAL_GUARD_VALIDATION`
   - Block force-push / deletion
   - Include administrators (otherwise sole admin bypass remains)
4. Validate with a docs-only PR into the base (must still run STRUCTURAL).
5. Rollback: disable ruleset/protection via admin UI/API (reversible).

Chicken-egg note: until this workflow exists on the PR head (or base after merge), GitHub cannot emit the check. Do **not** enable the required check before the workflow file is present on the evaluated head.

## False-positive / skip rules

- A green check that looks like “authorization” on PR must not exist.
- `PRODUCTION_RELEASE_READY` is **SKIPPED** on PR/push by design — skipped ≠ approved.
- `RELEASE_STATUS_REPORT` SUCCESS ≠ release approval.
- `PRODUCTION_RELEASE_APPROVED` is never set true by structural CI alone.

## Limitation (workflow self-modification)

A PR that rewrites `.github/workflows/release-guard.yml` to gut tests can still produce a green structural job **until** remote CODEOWNERS / dual review / ruleset review controls exist. Local CI cannot fully prove remote enforcement. Prefer CODEOWNERS on `.github/workflows/**` in a later authorized task.
