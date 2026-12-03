# MasterPalm — Release Guard de Hosting (P0)

## Objetivo

Impedir publicação no Firebase Hosting que reintroduza:

- `RangeError` em `CheckoutAttemptStore.newAttemptId` (`nextInt(1 << 32)` → dart2js `mC(0)`)
- remoção da contenção `kMassSalesWipeEnabled=false`
- API InfinitePay no browser
- site Hosting errado (`mastepalm` vs `masterpalm-58c46`)
- drift da baseline live / artefato mutado após homologação

## Baseline protegida

- Projeto/site: `masterpalm-58c46`
- Domínio: `app.mastepalm.com.br`
- `main.dart.js` SHA-256: `36a3d997dcaf072881de38731d37db7f5a751e124f995a55c2d8e6833a022ea0`
- Manifesto: `baseline/manifest.json`

`version.json` **não** é prova de procedência.

## Local persistente

Árvore canônica de **tooling de release**: `release-guard/` neste repositório (separada das fontes Flutter divergentes e de Functions).

Procedimento único: `docs/OFFICIAL_PUBLISH_PROCEDURE.md`  
Matriz de bypass: `docs/DEPLOY_PATH_MATRIX.md`  
Enforcement: `docs/ENFORCEMENT_PLAN.md`

## Uso

```powershell
# Validar candidato (não publica)
.\tools\ReleaseGuard.ps1 `
  -ArtifactDir <path-web-release> `
  -SourceDir <path-flutter-src> `
  -ManifestPath .\baseline\manifest.json `
  -FirebaseJsonPath .\templates\staging-hosting-only\firebase.json `
  -EnforceImmutableTree `
  -EvidenceDir .\evidence

# Suite oficial A–J + suite estendida
.\tools\RunOfficialValidationAJ.ps1
.\tools\RunGuardValidation.ps1

# Entrada oficial de publish (default = dry-run)
.\tools\PublishHostingOfficial.ps1 -ArtifactDir <path-web-release>
# ou
.\tools\SafeHostingDeploy.ps1 -ArtifactDir <path-web-release>
```

O wrapper só publica se:

1. `RELEASE_GUARD=PASS`
2. `-IAuthorizeProductionHostingDeploy`
3. `-ExplicitAuthorizationToken 'MASTERPALM_P0_GLOBAL_CHECKOUT_AUTHORIZED_EMERGENCY_HOSTING_DEPLOY'`
4. project/site = `masterpalm-58c46`

## Resultado

O guard retorna **somente**:

- `PASS` (exit 0)
- `BLOCKED` (exit 2)

## Integração

Caminho oficial: `PublishHostingOfficial.ps1`. Scripts legados principais têm soft gate (`AssertHostingDeployAllowed`).  
**CLI Firebase / console / IAM ainda permitem bypass** → `DIRECT_DEPLOY_BYPASS_POSSIBLE=true` até enforcement completo.

## Monitoramento pós-deploy

Ver `POST_DEPLOY_MONITORING.md`.
