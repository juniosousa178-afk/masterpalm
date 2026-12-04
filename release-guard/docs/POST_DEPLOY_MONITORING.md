# Checklist pós-publicação Hosting

Não gerar compras reais automaticamente.

## Checklist operacional

| # | Item | OK? |
|---|------|-----|
| 1 | Hash público `main.dart.js` == artefato aprovado | |
| 2 | Login loja | |
| 3 | Mercado Pago — iniciar preferência (sem pagamento real sem autorização) | |
| 4 | WhatsApp checkout 1 e N unidades | |
| 5 | Pré-pedidos / idempotência (`createPrePedidoIdempotent`) | |
| 6 | Proteção mass-wipe presente (`kMassSalesWipeEnabled=false` / mensagem) | |
| 7 | InfinitePay desabilitada para pagamentos (UI pode existir; sem `api.infinitepay.io` no browser) | |
| 8 | Firestore Rules intactas (sem deploy acidental nesta release) | |
| 9 | Erros JavaScript no console (ausência de `RangeError` / `mC(0)` no `att_`) | |
| 10 | Erros de Callables (sem falha sistemática) | |

## Sintético

1. SHA-256 live == artefato aprovado
2. Reexecutar Release Guard na cópia imutável publicada
3. HTTP 200 em `/`, `/index.html`
4. Bound `att_` > 0 no JS

## Resposta a regressão

1. Congelar deploys
2. Não rollback cego para `EABFFC43` / `a3c66f45` / `9121b18a`
3. Seguir `SAFE_ROLLBACK.md` / `EMERGENCY_PROCEDURE.md`
