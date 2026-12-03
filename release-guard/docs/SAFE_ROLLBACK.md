# Rollback seguro de Hosting — MasterPalm

## Princípio

Rollback = **promover um artefato previamente PASS**, não “voltar um release Firebase” às cegas.

## Proibido

- Rollback automático para `9121b18a` (RangeError checkout)
- Assumir que um release anterior no console é seguro sem re-hash
- Usar `version.json` como prova
- Publicar do workspace Flutter divergente sem forense

## Procedimento

1. Congelar novos deploys Hosting.
2. Identificar candidato: cópia imutável do artefato + SHA no manifesto / evidências.
3. `ReleaseGuard.ps1` no candidato → deve **PASS**.
4. Autorização explícita da tarefa de rollback.
5. `PublishHostingOfficial.ps1` / `SafeHostingDeploy.ps1`.
6. Checklist `POST_DEPLOY_MONITORING.md`.
7. Atualizar `baseline/manifest.json` só após confirmação (processo separado).

## Se não houver artefato PASS disponível

Não publicar. Reabrir patch mínimo a partir da árvore do artefato live (ver `EMERGENCY_PROCEDURE.md`).
