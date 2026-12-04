# MasterPalm Release Guard (persistente)

Ferramentas oficiais de segurança de publicação Hosting para `masterpalm-58c46`.

## Layout

```
release-guard/
  tools/          ReleaseGuard, SafeHostingDeploy, PublishHostingOfficial, validação
  baseline/       manifest.json (hashes protegidos)
  templates/      staging hosting-only (firebase.json / .firebaserc)
  docs/           procedimento, matriz, enforcement, emergência, monitoramento
  evidence/       saídas de validação (não commitar segredos)
  HASHES.json     inventário SHA-256 da persistência inicial
```

## Comandos

```powershell
.\tools\RunOfficialValidationAJ.ps1
.\tools\RunGuardValidation.ps1
.\tools\PublishHostingOfficial.ps1 -ArtifactDir <web-release>   # dry-run
```

Ver `docs/OFFICIAL_PUBLISH_PROCEDURE.md`.

## Aviso

`DIRECT_DEPLOY_BYPASS_POSSIBLE=true` enquanto `firebase deploy` / console / IAM permitirem publicação sem este wrapper. Ver `docs/DEPLOY_PATH_MATRIX.md` e `docs/ENFORCEMENT_PLAN.md`.
