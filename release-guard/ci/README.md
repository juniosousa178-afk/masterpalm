# CI — Release Guard

## Plataforma identificada

- Remoto: `https://github.com/juniosousa178-afk/masterpalm.git`
- Workflows existentes: **nenhum** (local e `origin`)
- Outros CI (GitLab/Azure/Jenkins): **não encontrados**
- Proposta: **GitHub Actions** → `ci/github-actions/release-guard.yml`

## Ativação (após autorização de commit)

1. Copiar `ci/github-actions/release-guard.yml` para `.github/workflows/release-guard.yml`
2. Incluir no commit isolado (ver `COMMIT_MANIFEST.json`)
3. Criar GitHub Environment `production-hosting` com required reviewers
4. **Não** configurar `FIREBASE_TOKEN` para auto-deploy neste workflow

## Gate local (igual ao CI)

```powershell
.\release-guard\tools\RunCiGate.ps1
```

Full parity (self-hosted / artefatos provisionados):

```powershell
$env:MASTERPALM_GUARD_GOOD_ARTIFACT = '<web-release>'
$env:MASTERPALM_GUARD_BAD_ARTIFACT = '<known-bad-web>'
$env:MASTERPALM_GUARD_GOOD_SOURCE = '<flutter-src>'
.\release-guard\tools\RunCiGate.ps1 -FullParityIfAvailable
```

Fail-closed: exit ≠ 0 ⇒ `RELEASE_GUARD=BLOCKED` ⇒ não publicar.
