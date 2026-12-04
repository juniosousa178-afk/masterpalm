# Procedimento de emergência — regressão de checkout

1. Congelar publicações Hosting
2. Confirmar hash live vs baseline protegida (`baseline/manifest.json`)
3. Rodar `tools/ReleaseGuard.ps1` no artefato suspeito
4. Se `BLOCKED` por `attemptId` / `mC(0)`: preparar patch mínimo `0x7fffffff` na árvore do artefato live, não no workspace divergente
5. Homologar com `RunGuardValidation.ps1` + testes Flutter críticos
6. Publicar somente via `SafeHostingDeploy.ps1` com autorização explícita
7. Validar funcionalmente WhatsApp + Mercado Pago
8. Atualizar `baseline/manifest.json` para o novo hash aprovado
