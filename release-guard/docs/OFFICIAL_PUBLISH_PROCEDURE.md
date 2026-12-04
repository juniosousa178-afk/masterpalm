# Procedimento único de publicação Hosting — MasterPalm

**Projeto/site:** `masterpalm-58c46`  
**Domínio:** `https://app.mastepalm.com.br`  
**Entrada oficial:** `release-guard/tools/PublishHostingOfficial.ps1`  
**Não publicar** com `firebase deploy --only hosting` direto.

## Separação de árvores

| Camada | Local canônico | Notas |
|--------|----------------|-------|
| Ferramentas de release | `release-guard/` neste repositório | Versionar no Git; independente do Flutter divergente |
| Fontes Flutter do artefato live | Árvore isolada do artefato homologado (ex.: emergency patch tree) | Não usar automaticamente o workspace principal divergente |
| Functions | `functions/` / `main/` | Deploy separado; fora do escopo deste guard |
| Artefato de produção | Pacote `web-release` imutável + hash no manifesto | `version.json` não é procedência |

## 1. Gerar artefato

1. Partir da árvore Flutter **do artefato live / patch homologado**, não do workspace divergente sem forense.
2. `flutter build web --release --no-tree-shake-icons` (toolchain alinhada ao manifesto).
3. Copiar `build/web` para um diretório imutável (ex.: `artifact/web-release-<sha>`).
4. Calcular SHA-256 de `main.dart.js` e tree hash do diretório.

## 2. Homologar

```powershell
cd release-guard
.\tools\ReleaseGuard.ps1 `
  -ArtifactDir <web-release> `
  -SourceDir <flutter-src-homologada> `
  -ManifestPath .\baseline\manifest.json `
  -FirebaseJsonPath .\templates\staging-hosting-only\firebase.json `
  -EnforceImmutableTree `
  -EvidenceDir .\evidence
```

Resultado aceito: **PASS**. Qualquer **BLOCKED** encerra o fluxo.

Suite oficial:

```powershell
.\tools\RunOfficialValidationAJ.ps1
.\tools\RunGuardValidation.ps1
```

## 3. Solicitar autorização

Publicação exige:

- `-IAuthorizeProductionHostingDeploy`
- `-ExplicitAuthorizationToken` igual ao token da tarefa autorizada vigente  
  (hoje: `MASTERPALM_P0_GLOBAL_CHECKOUT_AUTHORIZED_EMERGENCY_HOSTING_DEPLOY` — rotacionar no plano de enforcement)

Sem autorização → apenas **DRY_RUN** (sem publish).

## 4. Publicar

```powershell
.\tools\PublishHostingOfficial.ps1 `
  -ArtifactDir <web-release> `
  -SourceDir <flutter-src-homologada> `
  -IAuthorizeProductionHostingDeploy `
  -ExplicitAuthorizationToken '<TOKEN_AUTORIZADO>'
```

Internamente: Release Guard → marcador PASS → `SafeHostingDeploy` → `firebase deploy --only hosting:masterpalm-58c46`.

## 5. Validar produção

Seguir `POST_DEPLOY_MONITORING.md` (hash público, login, MP, WhatsApp, pré-pedidos, mass-wipe, InfinitePay off para pagamentos, rules, erros JS/Callables).  
Não gerar compras reais automaticamente.

## 6. Emergência

Seguir `EMERGENCY_PROCEDURE.md`. Não rollback cego para hashes conhecidos ruins (`9121b18a`, etc.).

## 7. Evitar rollback inseguro

1. Confirmar hash live atual vs manifesto.
2. Rodar Release Guard no artefato candidato a rollback.
3. Só promover artefato que obtém **PASS**.
4. Atualizar `baseline/manifest.json` **somente após** validação + autorização separada (nunca no mesmo processo automático que aprova o release sem revalidar).

## Baseline / manifesto

- Alterar hashes do manifesto exige revalidação completa.
- Artefato antigo ≠ novo: promoção exige PASS + autorização.
- Baseline live é consultada pelo guard (salvo skip explícito só em testes).
- Drift / concorrência: se live ≠ esperado → **BLOCKED**.
- Esvaziar `knownBadArtifacts` / padrões obrigatórios e tentar publicar bundle ruim ainda falha nas checagens executáveis JS (fail-closed).
