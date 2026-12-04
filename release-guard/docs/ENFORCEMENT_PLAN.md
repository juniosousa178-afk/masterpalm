# Plano de enforcement — Release Guard (sem alteração IAM nesta tarefa)

## Fluxo alvo

```
Código homologado
  → testes críticos Flutter
  → build web imutável
  → Release Guard (PASS|BLOCKED)
  → artefato + evidência versionados
  → autorização manual explícita
  → publicação controlada (credencial exclusiva)
  → monitoramento pós-deploy
```

## Controles planejados (não aplicados agora)

| Controle | Status | Ação futura |
|----------|--------|-------------|
| CI gate obrigatório (`RunOfficialValidationAJ` + `ReleaseGuard`) | **REQUIRED** — pendente | Criar workflow que falha merge/release sem PASS |
| Aprovação manual (environment protection / reviewer) | **REQUIRED** — pendente | GitHub Environment `production-hosting` com reviewers |
| Credencial de publicação exclusiva | **REQUIRED** — pendente | SA só Hosting deploy; sem key em laptops de dev |
| Least privilege | Plano pronto — **não** remover permissões agora | Remover `firebase deploy` amplo de contas humanas após SA |
| Restrição deploy direto | Soft gates no repo | Completar: patch restante scripts; opcional deny policy org |
| Auditoria | Evidências locais em `release-guard/evidence/` | Centralizar logs Cloud Audit + anexar hash evidência |
| Rotação do token de autorização | Pendente | Substituir token de emergência P0 por token por release |
| Baseline update | Manual + revalidação | Proibir script que atualize manifesto e publique no mesmo passo |

## CI_GATE_REQUIRED

`true` — sem CI, o soft gate do repo é insuficiente contra CLI/console.

## MANUAL_APPROVAL_REQUIRED

`true` — já exigido no `SafeHostingDeploy`; reforçar com reviewer humano no CI.

## LEAST_PRIVILEGE_PLAN_READY

`true` (documento). **IAM não alterado** nesta tarefa.

## O que já está em vigor localmente

1. `release-guard/` persistido no repositório de tooling.
2. Wrapper fail-closed + autorização explícita.
3. Soft gate em `deploy_full`, `deploy-completo`, `build-e-deploy-tudo`, `atualizar-tudo`, `deploy-tudo`.
4. Documentação oficial de publicação e matriz de bypass.

## Critério para DECISION A (futuro)

`DIRECT_DEPLOY_BYPASS_POSSIBLE=false` na prática operacional (CI + SA exclusiva + IAM humano sem Hosting deploy + scripts restantes patched).
