# Plano de menor privilégio / bypass Hosting (sem alterar IAM nesta tarefa)

`DIRECT_DEPLOY_BYPASS_POSSIBLE=true` enquanto identidades com permissão Firebase Hosting Admin / Editor puderem `firebase deploy` ou publicar pelo Console.

## Identidades a mapear (inventário operacional — não alterado agora)

| Classe | Exemplos / onde olhar | Risco |
|--------|----------------------|-------|
| Usuários administradores | Owners/Editors no projeto `masterpalm-58c46` (Firebase/GCP IAM) | Deploy direto CLI/console |
| Contas de serviço | CI SA, deploy SA, `firebase-adminsdk` | Se key em laptop/CI sem gate → bypass |
| Credenciais locais | `firebase login` em máquinas de dev | Bypass dos soft gates do repo |
| CI | GitHub Actions (hoje: **sem** workflow de deploy Hosting) | Futuro: só SA mínima + environment |
| Acesso emergencial | Break-glass account | Permitido só com procedimento `EMERGENCY_PROCEDURE.md` + auditoria |

## Plano de menor privilégio (futuro; IAM_CHANGES=0 agora)

1. Inventariar membros do projeto Firebase/GCP com Hosting deploy.
2. Criar SA exclusiva `hosting-publisher` com permissão mínima Hosting + token só em Environment GitHub com reviewers.
3. Remover Hosting deploy de contas humanas de desenvolvimento (após SA estável).
4. Proibir keys JSON em working trees; usar OIDC/Workload Identity quando possível.
5. Soft gates do repo permanecem; CLI bypass só via break-glass documentado.

## Separação

- **Dev:** build + Release Guard + PR.
- **Homologador:** aprova artefato/hash.
- **Publisher:** única identidade que executa deploy Hosting.
- **Emergência:** conta break-glass + token de tarefa + post-mortem.
