# Design de aprovação manual — publicação Hosting

## Princípio

Nenhuma aprovação pode ser inferida automaticamente de um commit, PR merge ou CI verde.

CI **PASS** = artefato/código elegível para *pedido* de publicação.  
Publicação = passo humano separado.

## Requisitos antes de publicar

1. `RELEASE_GUARD=PASS` (CI gate +/ou `ReleaseGuard.ps1` local)
2. Artefato imutável (diretório fixo; tree hash registrado)
3. Hash `main.dart.js` validado vs manifesto / aprovação da release
4. Projeto `masterpalm-58c46`
5. Site Hosting `masterpalm-58c46` (não `mastepalm`)
6. Comparação com Hosting live atual (baseline drift check)
7. Registro de auditoria (evidence JSON + tarefa autorizadora)

## Mecanismos

| Camada | Controle |
|--------|----------|
| Script | `SafeHostingDeploy.ps1` / `PublishHostingOfficial.ps1` exigem `-IAuthorizeProductionHostingDeploy` + token explícito da tarefa |
| GitHub | Environment `production-hosting` com **required reviewers** (workflow prepared; sem deploy automático) |
| Operacional | Checklist `POST_DEPLOY_MONITORING.md` pós-publish |

## Token de autorização

- Frase de autorização de **tarefa**, não credencial Firebase.
- Rotacionar por release (plano de enforcement).
- Commit CI verde **não** substitui o token.

## Fluxo

```
PR/push → CI Release Guard PASS
  → operador homologa artefato imutável
  → solicitação de autorização (humano)
  → PublishHostingOfficial com flags explícitas
  → auditoria + monitoramento
```
