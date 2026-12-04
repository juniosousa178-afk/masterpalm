# Matriz de caminhos de deploy Hosting — masterpalm-58c46

`DIRECT_DEPLOY_BYPASS_POSSIBLE=true` enquanto Firebase CLI / IAM permitir `firebase deploy` sem o wrapper.

## Caminhos mapeados

| # | Caminho | Tipo | Passa pelo Release Guard? | Estado |
|---|---------|------|---------------------------|--------|
| 1 | `release-guard/tools/PublishHostingOfficial.ps1` | Oficial | Sim (obrigatório) | **CANÔNICO** |
| 2 | `release-guard/tools/SafeHostingDeploy.ps1` | Oficial | Sim + auth explícita | **CANÔNICO** |
| 3 | `scripts/deploy_full.ps1` (hosting) | Script legado | Soft gate `AssertHostingDeployAllowed` | Gated; ainda chama CLI se PASS recente / unsafe env |
| 4 | `scripts/deploy-completo.ps1 -Deploy` | Script legado | Soft gate | Gated |
| 5 | `scripts/build-e-deploy-tudo.ps1` | Script legado | Soft gate | Gated |
| 6 | `scripts/atualizar-tudo.ps1` | Script legado | Soft gate | Gated |
| 7 | `deploy-tudo.ps1` | Script raiz | Soft gate | Gated |
| 8 | `scripts/ATUALIZAR-TUDO-COMANDOS.ps1` | Script legado | **Não** (ainda) | **BYPASS** |
| 9 | `scripts/build-installer-hosting.ps1` | Script | Verificar uso | Potencial bypass se deploy |
| 10 | `scripts/deploy-catalogo.ps1` | Script | Depende do alvo | Revisar |
| 11 | `npm run firebase:deploy` | npm → `atualizar-firebase.ps1 -DeployFunctions` | Functions only | Fora do Hosting guard |
| 12 | `firebase deploy` / `firebase deploy --only hosting` / `hosting:mastepalm` | CLI manual | **Não** | **BYPASS** |
| 13 | Conta de serviço / CI com token | Credencial | **Não** (sem workflow no repo) | **BYPASS** se usada |
| 14 | GitHub Actions / `.github` | CI | Ausente neste workspace | N/A local; se criado sem gate → bypass |
| 15 | Console Firebase / API Hosting | Console | **Não** | **BYPASS** |
| 16 | `.phase3d-android-sandbox/scripts/*deploy*` | Sandbox cópia | Soft gate não aplicado | **BYPASS** (sandbox) |

## Sites Hosting

| Target | Site ID | Uso |
|--------|---------|-----|
| `masterpalm-58c46` | `masterpalm-58c46` | App produção (`app.mastepalm.com.br`) — **único permitido pelo guard** |
| `mastepalm` | `mastepalm` | Outro site; deploy aqui é rejeitado pelo guard se esperado = `masterpalm-58c46` |

## Conclusão

- Soft gates reduzem bypass via scripts principais do repo.
- **Não** afirmar que o guard é obrigatório de ponta a ponta: CLI, console, IAM e scripts não patched ainda permitem publicação sem PASS.
- Enforcement completo exige CI obrigatório + credencial exclusiva + remoção/restrição de IAM (plano separado; **não** executado nesta tarefa).
