# Evidence gates (separated)

| Gate / Check name | Tool / Job | When | Fixtures OK? | Means release approved? |
|-------------------|------------|------|--------------|-------------------------|
| **STRUCTURAL_GUARD_VALIDATION** | RunCiGate.ps1 | PR / push / dispatch | Yes | **No** |
| FLUTTER_CHECKOUT_REGRESSION | RunFlutterCheckoutGate.ps1 | all (diagnostic on PR) | Source + real tests | **No** (SKIP≠PASS) |
| PRODUCTION_ARTIFACT_VALIDATION | RunProductionArtifactGate.ps1 | all (diagnostic on PR) | **Rejected** | **No** |
| **RELEASE_STATUS_REPORT** | EvaluateReleaseAuthorization.ps1 | **PR / push only** | N/A | **Never** — SUCCESS = report only; always `PRODUCTION_RELEASE_READY=false` |
| **PRODUCTION_RELEASE_READY** | EvaluateReleaseAuthorization.ps1 | **workflow_dispatch only** | **Rejected** | Job **FAIL** if blocked; SUCCESS only when all gates PASS + explicit auth. **Still not a deploy.** |

## Required check recommendations (do not apply remotely in this task)

### Merge of Release Guard tooling
- **Require:** `STRUCTURAL_GUARD_VALIDATION`
- **Do not require for merge:** `FLUTTER_CHECKOUT_REGRESSION`, `PRODUCTION_ARTIFACT_VALIDATION`, `RELEASE_STATUS_REPORT`, `PRODUCTION_RELEASE_READY`, `Vercel`, Hosting publish placeholder

### Future release authorization (dispatch)
- **Interpret:** `PRODUCTION_RELEASE_READY` SUCCESS ⇒ readiness evaluation passed (PublishHostingOfficial still required)
- **Interpret:** `PRODUCTION_RELEASE_READY` FAILURE ⇒ `PRODUCTION_RELEASE_READY=false` / BLOCKED
- Skipped / continue-on-error jobs are **never** evidence of approval

## False-positive rule

A green GitHub check named like “authorization” on PR must not exist.  
Legacy name `HOSTING_DEPLOY_AUTHORIZATION` was removed from the PR/push job matrix for this reason.

`PRODUCTION_RELEASE_APPROVED` is never set true by CI structural success or by `PRODUCTION_RELEASE_READY` alone.
