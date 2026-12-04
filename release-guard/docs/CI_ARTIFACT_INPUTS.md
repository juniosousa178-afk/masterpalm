# MASTERPALM_GUARD_* — resolução de evidências no CI

## Variáveis

| Variável | Obrigatória quando | Conteúdo |
|----------|-------------------|----------|
| `MASTERPALM_GUARD_GOOD_ARTIFACT` | `RequireProductionEvidence` / full parity | Diretório imutável `web-release` com `main.dart.js` |
| `MASTERPALM_GUARD_BAD_ARTIFACT` | Opcional (negativo) | Bundle known-bad para regressão |
| `MASTERPALM_GUARD_GOOD_SOURCE` | Full + Flutter tests | Árvore Flutter homologada |

## O que o runner GitHub **não** pode usar

- Paths locais Windows (`C:\Users\...\Temp\...`)
- Credenciais Firebase / SA keys no repositório
- Secrets de produção em builds de PR

## Como obter evidências confiáveis

| Evidência | Fonte no CI |
|-----------|-------------|
| Artefato imutável | Upload prévio como GitHub Actions Artifact (workflow autorizado) → download no job `workflow_dispatch` → path em `good_artifact_path` |
| Hash aprovado | `release-guard/baseline/manifest.json` (versionado) + SHA do artefato |
| Testes Flutter Web críticos | `flutter test` via `ReleaseGuard.ps1` sobre `MASTERPALM_GUARD_GOOD_SOURCE` (checkout do repo ou árvore anexada) |
| Checkout MP / WhatsApp | Marcadores no bundle (`createPrePedidoIdempotent`, mensagem WhatsApp) + testes críticos locais; **sem** compras reais |
| Mass-wipe | Fonte `kMassSalesWipeEnabled=false` + mensagem no JS |
| Baseline de produção | Download **público** de `https://app.mastepalm.com.br/main.dart.js` (sem secret) |

## Fail-closed

- Gate estrutural (PR): fixtures em `release-guard/fixtures/ci/` — sem Windows paths.
- Publicação / evidência de produção: se `require_production_evidence=true` e artefato ausente → **`CI_RESULT=BLOCKED`**.
- Nenhum deploy em PR.
- Aprovação manual + `PublishHostingOfficial.ps1` fora do auto-deploy.
