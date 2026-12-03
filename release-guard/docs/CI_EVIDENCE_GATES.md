# Evidence gates (separated)

| Gate | Tool | Fixtures OK? | Means release approved? |
|------|------|--------------|-------------------------|
| STRUCTURAL_GUARD_VALIDATION | RunCiGate.ps1 | Yes | **No** |
| FLUTTER_CHECKOUT_REGRESSION | RunFlutterCheckoutGate.ps1 | Source markers + real flutter tests | **No** (SKIP≠PASS) |
| PRODUCTION_ARTIFACT_VALIDATION | RunProductionArtifactGate.ps1 | **Rejected** | **No** |
| HOSTING_DEPLOY_AUTHORIZATION | EvaluateReleaseAuthorization.ps1 | **Rejected** | READY_FOR_AUTHORIZATION only with all PASS + explicit auth; **never deploys** |

PRODUCTION_RELEASE_APPROVED is never set true by CI structural success.