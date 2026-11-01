/**
 * node --test test/shippingExport.test.js
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Timestamp } from "firebase-admin/firestore";

import {
  SHIPPING_EXPORT_STATUS,
  SHIPPING_EXPORT_ERROR,
  SHIPPING_EXPORT_TRIGGER,
  SHIPPING_EXPORT_RESOLUTION,
  SUPERFRETE_MASTERPALM_EXPORT_CONTRACT_VERIFIED,
  shippingExportOperationId,
  shippingExportDocId,
  detectShippingExportTrigger,
  classifyShippingRequirement,
  evaluateShippingCutover,
  parseShippingCutoverUtc,
  buildShippingOrder,
  buildMelhorEnvioCartRequest,
  classifyProviderHttpStatus,
  classifyProviderNetworkError,
  exportShippingOrder,
  exportSuperFrete,
  handlePrePedidoShippingExportUpdate,
  authorizeMerchantConfirmation,
  createShippingExportHandlers,
  sanitizeProductName,
  summarizeProviderValidationError,
  validateMelhorEnvioCartRequest,
  assessMasterPalmAddressQuality,
  cepMatchesUf,
  resolveSenderIdentity,
  SENDER_IDENTITY,
  SENDER_PERSON_TYPE,
  isValidCpfDigits,
  isValidCnpj,
  normalizeCnpj,
  isCnpjShape,
  MASTERPALM_ADDRESS_MIN_LENGTH,
  MASTERPALM_ADDRESS_RULE,
  meaningfulLength,
  validateRecipientAddressQuality,
  validateDeliveryAddressInput,
  shippingPayloadFingerprint,
  requiresAddressCorrection,
  hasSpecificProviderFieldPaths,
  SHIPPING_RETRY_FIELDS_UNCHANGED_MESSAGE,
  SHIPPING_AUDIT_COL,
} from "../src/shippingExport.js";
import { createMelhorEnvioHandlers } from "../src/melhorEnvioIntegration.js";
import { SHIPPING_QUOTE_ERROR, SHIPPING_QUOTE_RETENTION_MS } from "../src/shippingQuoteReceipt.js";
import { makeDb } from "./shippingMemoryDb.js";

const STORE_A = "loja-a";
const STORE_B = "loja-b";
const ORDER = "pedido-1";
const TOKEN_A = "token_loja_a_abcdefghijklmnopqrstuvwxyz";
const TOKEN_B = "token_loja_b_abcdefghijklmnopqrstuvwxyz";
const CUTOVER_MS = Date.parse("2026-10-30T00:00:00Z");
const CREATED_AFTER = CUTOVER_MS + 60_000;
const PAYMENT_ID = "123456789";
const RECEIPT = "a".repeat(32);
const QUOTE_ID = `${RECEIPT}.0`;
const ME_PACKAGE = { weight: 0.45, height: 10, width: 20, length: 30 };

// ---------------------------------------------------------------------------
// Dados
// ---------------------------------------------------------------------------

const SENDER = {
  name: "Loja A Ltda",
  companyDocument: "12345678000190",
  phone: "11988887777",
  postalCode: "01310100",
  address: "Rua da Loja",
  number: "50",
  district: "Centro",
  city: "Sao Paulo",
  state: "SP",
  shippingDocument: "declaracao_conteudo",
};

function order(provider = "melhor_envio", extra = {}) {
  const serviceId = provider === "superfrete" ? 1 : 4;
  return {
    lojaId: STORE_A,
    status: "pendente",
    total: 165,
    subtotal: 150,
    pagamento: "pix",
    cliente: {
      nome: "Maria Cliente",
      cpf: "98765432100",
      email: "maria@example.com",
      telefone: "11977776666",
      endereco: {
        cep: "20040020",
        rua: "Av Rio Branco",
        numero: "100",
        complemento: "ap 3",
        bairro: "Centro",
        cidade: "Rio de Janeiro",
        estado: "RJ",
      },
    },
    itens: [
      { productId: "p1", nome: "Colar Prata", quantidade: 2, precoUnitario: 50, total: 100 },
      { productId: "p2", nome: "Brinco\nFolheado", quantidade: 1, precoUnitario: 50, total: 50 },
    ],
    frete: {
      nome: "SEDEX",
      valor: 15,
      gratis: false,
      tipo: provider,
      plataforma: provider,
      ...(provider === "superfrete" ? { servico_id: serviceId } : { service_id: serviceId }),
      shippingQuoteId: QUOTE_ID,
    },
    ...extra,
  };
}

function receiptDocs({ storeId = STORE_A, provider = "melhor_envio" } = {}) {
  const serviceId = provider === "superfrete" ? "1" : "4";
  return {
    [`lojas/${storeId}/shipping_quotes/${RECEIPT}`]: {
      storeId,
      provider,
      originCep: "01310100",
      destinationCep: "20040020",
      items: [{ productId: "p1", quantity: 2 }, { productId: "p2", quantity: 1 }],
      canonicalPackage: { weightGrams: 450, heightCm: 10, widthCm: 20, lengthCm: 30 },
      providerPackage: ME_PACKAGE,
      insuranceValue: 150,
      options: [{ serviceId, serviceName: "SEDEX", carrierName: "Correios", companyId: "1", price: 15, deadlineDays: 3 }],
      quotedAtMs: CREATED_AFTER - 60_000,
      expiresAtMs: CREATED_AFTER + 60 * 60_000,
      // Relativo ao relógio real, como os leases destes testes (exportShippingOrder usa Date.now()).
      retainUntilMs: Date.now() + SHIPPING_QUOTE_RETENTION_MS,
    },
  };
}

function storeDocs({ storeId = STORE_A, token = TOKEN_A, provider = "melhor_envio", flag = true, sandbox = false, sender = SENDER } = {}) {
  const key = provider === "superfrete" ? "superfrete" : "melhor_envio";
  const flagKey = provider === "superfrete" ? "shippingAutoExportSuperFrete" : "shippingAutoExportMelhorEnvio";
  return {
    [`lojas/${storeId}/config/fretes_secrets`]: {
      ...(token ? { [key]: { token, sandbox } } : {}),
      automation: { [flagKey]: flag },
      ...(sender ? { sender } : {}),
    },
    [`lojas/${storeId}/config/fretes`]: { cepOrigem: "01310100" },
    ...receiptDocs({ storeId, provider }),
  };
}

function marker({ storeId = STORE_A, orderId = ORDER, status = "applied" } = {}) {
  return { [`_mp_webhook_processed/${PAYMENT_ID}`]: { status, lojaId: storeId, orderId } };
}

function paidAfter(o) {
  return { ...o, status: "paid", statusPagamento: "aprovado", paymentId: PAYMENT_ID, paidAt: "ts", saleOperationId: "op" };
}

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) };
}

/** fetch simulado: POST responde com `post` (status/body) ou lança `throwOnPost`. */
function makeFetch({ post = { status: 201, body: { id: "me-cart-1" } }, throwOnPost = null } = {}) {
  const calls = [];
  const impl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method, auth: opts.headers?.Authorization, body: opts.body ? JSON.parse(opts.body) : null });
    if (throwOnPost) throw throwOnPost;
    return response(post.status, post.body);
  };
  impl.calls = calls;
  impl.posts = () => calls.filter((c) => c.method === "POST");
  return impl;
}

const timeoutError = () => new Error("Request timeout after 15000ms");
const dnsError = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });

const newDb = (docs) => makeDb(docs, { createTimeMs: CREATED_AFTER });

async function runPaid({ db, fetchImpl, o = order(), storeId = STORE_A, createTimeMs = CREATED_AFTER, cutoverMs = CUTOVER_MS }) {
  db.docs.set(`lojas/${storeId}/pre_pedidos/${ORDER}`, paidAfter(o));
  return handlePrePedidoShippingExportUpdate({
    db,
    collectionLojas: "lojas",
    storeId,
    orderId: ORDER,
    before: o,
    after: paidAfter(o),
    createTimeMs,
    cutoverMs,
    fetchImpl,
  });
}

const exportDoc = (db, provider = "melhor_envio", storeId = STORE_A) =>
  db.docs.get(`lojas/${storeId}/shipping_preorders/${shippingExportDocId(provider, ORDER)}`);
const orderDoc = (db, storeId = STORE_A) => db.docs.get(`lojas/${storeId}/pre_pedidos/${ORDER}`);

function handlers(db, { allowed = true, data = {}, fetchImpl = makeFetch(), cutoverMs = CUTOVER_MS } = {}) {
  return createShippingExportHandlers({
    db,
    collectionLojas: "lojas",
    canManageStoreConfigServerSide: async () => allowed,
    checkRateLimit: async () => {},
    getCallableIdentifier: () => "uid-1",
    fetchWithTimeout: fetchImpl,
    request: { auth: { uid: "uid-1", token: {} }, data },
    cutoverMs,
  });
}

const retryCallable = (db, fetchImpl, resolution) =>
  handlers(db, { data: { lojaId: STORE_A, orderId: ORDER, ...(resolution ? { resolution } : {}) }, fetchImpl }).retryShippingExport();

// ---------------------------------------------------------------------------
// Regras puras
// ---------------------------------------------------------------------------

describe("modelo e gatilho", () => {
  it("operationId determinístico por provedor/loja/pedido", () => {
    assert.equal(shippingExportOperationId("melhor_envio", STORE_A, ORDER), "shipping:melhor_envio:loja-a:pedido-1");
    assert.equal(shippingExportOperationId("", STORE_A, ORDER), "");
  });

  it("pagamento aprovado e confirmação do lojista disparam; o resto não", () => {
    const o = order();
    assert.equal(detectShippingExportTrigger(o, paidAfter(o))?.trigger, SHIPPING_EXPORT_TRIGGER.PAYMENT_APPROVED);
    assert.equal(detectShippingExportTrigger(paidAfter(o), paidAfter(o)), null);
    assert.equal(
      detectShippingExportTrigger(o, { ...o, status: "confirmado", vendaId: "v1" })?.trigger,
      SHIPPING_EXPORT_TRIGGER.MERCHANT_CONFIRMED,
    );
    assert.equal(detectShippingExportTrigger(o, { ...o, status: "confirmado" }), null);
    assert.equal(detectShippingExportTrigger(o, { ...o, status: "paid" }), null, "paid sem paymentId");
    assert.equal(detectShippingExportTrigger(o, { ...o, observacao: "x" }), null, "seleção/edição não dispara");
    assert.equal(detectShippingExportTrigger({ ...o, status: "confirmado" }, { ...o, status: "enviado", vendaId: "v" }), null);
    assert.equal(detectShippingExportTrigger(o, { ...o, status: "cancelado" }), null);
  });

  it("retirada, combinar, manual e cancelado não exigem envio", () => {
    assert.equal(classifyShippingRequirement(order()).required, true);
    assert.equal(classifyShippingRequirement({ frete: { tipo: "retirada", plataforma: "manual" } }).required, false);
    assert.equal(classifyShippingRequirement({ frete: { tipo: "combinar", plataforma: "manual" } }).required, false);
    assert.equal(classifyShippingRequirement({ frete: { tipo: "sedex", plataforma: "manual" } }).required, false);
    assert.equal(classifyShippingRequirement(order("melhor_envio", { status: "cancelado" })).required, false);
  });

  it("corte: só UTC explícito; sem configuração ou pedido histórico nunca exporta", () => {
    assert.equal(evaluateShippingCutover({ createTimeMs: CREATED_AFTER, cutoverMs: null }).ok, false);
    assert.equal(evaluateShippingCutover({ createTimeMs: CUTOVER_MS - 1, cutoverMs: CUTOVER_MS }).reason, "historical_order");
    assert.equal(evaluateShippingCutover({ createTimeMs: CREATED_AFTER, cutoverMs: CUTOVER_MS }).ok, true);
    assert.equal(parseShippingCutoverUtc("2026-10-30T00:00:00Z"), CUTOVER_MS);
    assert.equal(parseShippingCutoverUtc("2026-10-30T00:00:00.000Z"), CUTOVER_MS);
    for (const bad of ["", "lixo", "2026-10-30T00:00:00", "2026-10-30T00:00:00-03:00", "2026-10-30", "30/10/2026"]) {
      assert.equal(parseShippingCutoverUtc(bad), null, bad);
    }
  });

  it("corte obrigatório no deploy: defineString sem padrão, com regex UTC; nada de process.env/relógio", () => {
    const src = readFileSync(new URL("../index.js", import.meta.url), "utf8");
    const i = src.indexOf("const SHIPPING_AUTO_EXPORT_CUTOVER = defineString(");
    assert.ok(i > 0);
    const block = src.slice(i, src.indexOf("});", i) + 3);
    assert.ok(!/default\s*:/.test(block), "sem default → deploy falha fechado se ausente");
    assert.match(block, /validationRegex: SHIPPING_CUTOVER_UTC_PATTERN/);
    assert.ok(!/default\s*:|ex\.:\s*\d{4}-/.test(block), "sem data de exemplo/padrão");
    assert.ok(!src.includes("process.env[SHIPPING_AUTO_EXPORT_CUTOVER_ENV]"));
    assert.match(src, /function shippingCutoverMs\(\) \{\s*return parseShippingCutoverUtc\(SHIPPING_AUTO_EXPORT_CUTOVER\.value\(\)\);/);
    assert.equal((src.match(/cutoverMs: shippingCutoverMs\(\)/g) ?? []).length, 4, "pagamento, trigger e dois callables");
  });

  it("payload Melhor Envio: contrato do carrinho (strings, volume cotado, documento/bairro, sem e-mail)", () => {
    const quote = {
      provider: "melhor_envio", shippingQuoteId: QUOTE_ID, serviceId: "4", serviceName: "SEDEX",
      carrierName: "Correios", quotedPrice: 15, chargedPrice: 15, deadlineDays: 3,
      insuranceValue: 150, providerPackage: ME_PACKAGE,
    };
    const built = buildShippingOrder({ order: order(), storeId: STORE_A, orderId: ORDER, provider: "melhor_envio", sender: SENDER, quote });
    assert.equal(built.ok, true);
    const body = buildMelhorEnvioCartRequest(built.shippingOrder);
    assert.equal(body.service, 4);
    assert.deepEqual(body.volumes, [{ height: 10, width: 20, length: 30, weight: 0.45 }]);
    assert.deepEqual(body.products, [
      { name: "Colar Prata", quantity: "2", unitary_value: "50.00" },
      { name: "Brinco Folheado", quantity: "1", unitary_value: "50.00" },
    ]);
    assert.equal(body.options.insurance_value, 150);
    assert.equal(body.options.non_commercial, true);
    assert.equal(body.options.invoice, undefined);
    assert.equal(body.from.company_document, "12345678000190");
    assert.equal(body.from.state_register, undefined);
    assert.equal(body.to.document, "98765432100");
    assert.equal(body.to.district, "Centro");
    assert.equal(body.to.email, undefined);
    assert.equal(body.to.postal_code, "20040020");

    const nfOk = buildShippingOrder({
      order: order("melhor_envio", { notaFiscal: { chave: "1".repeat(44) } }),
      storeId: STORE_A, orderId: ORDER, provider: "melhor_envio",
      sender: { ...SENDER, shippingDocument: "nota_fiscal", stateRegister: "123456789" }, quote,
    });
    const nfBody = buildMelhorEnvioCartRequest(nfOk.shippingOrder);
    assert.equal(nfBody.options.non_commercial, false);
    assert.deepEqual(nfBody.options.invoice, { key: "1".repeat(44) });
    assert.equal(nfBody.from.state_register, "123456789");
  });

  it("dados fiscais/destinatário incompletos falham fechado (nada inventado)", () => {
    const quote = { provider: "melhor_envio", serviceId: "4", insuranceValue: 150, providerPackage: ME_PACKAGE };
    const b = (o, sender = SENDER) => buildShippingOrder({ order: o, storeId: STORE_A, orderId: ORDER, provider: "melhor_envio", sender, quote });
    assert.equal(b(order(), { ...SENDER, address: "" }).code, SHIPPING_EXPORT_ERROR.SENDER_DATA_REQUIRED);
    const nfSemChave = b(order(), { ...SENDER, shippingDocument: "nota_fiscal", stateRegister: "123" });
    assert.equal(nfSemChave.code, SHIPPING_EXPORT_ERROR.SHIPPING_DOCUMENT_DATA_REQUIRED);
    const nfSemIE = b(order("melhor_envio", { notaFiscal: { chave: "1".repeat(44) } }), { ...SENDER, shippingDocument: "nota_fiscal" });
    assert.equal(nfSemIE.code, SHIPPING_EXPORT_ERROR.SHIPPING_DOCUMENT_DATA_REQUIRED);
    for (const field of ["numero", "bairro"]) {
      const o = order();
      o.cliente.endereco[field] = "";
      assert.equal(b(o).code, SHIPPING_EXPORT_ERROR.RECIPIENT_DATA_INCOMPLETE, field);
    }
    const semCpf = order();
    semCpf.cliente.cpf = "";
    assert.equal(b(semCpf).code, SHIPPING_EXPORT_ERROR.RECIPIENT_DATA_INCOMPLETE);
    assert.equal(b(order(), SENDER).ok, true);
    assert.equal(buildShippingOrder({ order: order(), storeId: STORE_A, orderId: ORDER, provider: "melhor_envio", sender: SENDER, quote: null }).ok, false);
    assert.equal(sanitizeProductName("  a\u0000b\n c  "), "a b c");
  });

  it("classificação: 4xx falha; 408/5xx/timeout incerto; erro antes de conectar falha", () => {
    assert.equal(classifyProviderHttpStatus(401).code, SHIPPING_EXPORT_ERROR.PROVIDER_AUTH_FAILED);
    assert.equal(classifyProviderHttpStatus(403).outcome, "failed");
    assert.equal(classifyProviderHttpStatus(422).code, SHIPPING_EXPORT_ERROR.PROVIDER_VALIDATION_FAILED);
    assert.equal(classifyProviderHttpStatus(429).code, SHIPPING_EXPORT_ERROR.PROVIDER_RATE_LIMITED);
    assert.equal(classifyProviderHttpStatus(500).outcome, "unknown");
    assert.equal(classifyProviderHttpStatus(408).outcome, "unknown");
    assert.equal(classifyProviderNetworkError(timeoutError()).outcome, "unknown");
    assert.equal(classifyProviderNetworkError(new TypeError("fetch failed")).outcome, "unknown");
    assert.equal(classifyProviderNetworkError(dnsError()).outcome, "failed");
    assert.equal(classifyProviderNetworkError({ cause: { code: "ECONNRESET" } }).outcome, "unknown");
  });

  it("sem reconciliação por tag: nenhuma listagem do carrinho é usada", () => {
    const src = readFileSync(new URL("../src/shippingExport.js", import.meta.url), "utf8");
    assert.ok(!src.includes("me/cart?page"));
    assert.ok(!src.includes("findMelhorEnvioCartItemByTag"));
    assert.ok(!src.includes("cartItemHasTag"));
  });
});

// ---------------------------------------------------------------------------
// Melhor Envio — fluxo
// ---------------------------------------------------------------------------

describe("Melhor Envio — exportação após pagamento aprovado", () => {
  it("edição sem confirmação (seleção do frete) não chama o provedor", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    const fetchImpl = makeFetch();
    const o = order();
    db.docs.set(`lojas/${STORE_A}/pre_pedidos/${ORDER}`, o);
    const res = await handlePrePedidoShippingExportUpdate({
      db, collectionLojas: "lojas", storeId: STORE_A, orderId: ORDER,
      before: o, after: { ...o, observacao: "troca de frete" },
      createTimeMs: CREATED_AFTER, cutoverMs: CUTOVER_MS, fetchImpl,
    });
    assert.equal(res.skipped, true);
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(db.writes.length, 0);
  });

  it("gatilho antigo desligado: criação do pré-pedido é no-op e não há outro gatilho de criação", () => {
    const src = readFileSync(new URL("../index.js", import.meta.url), "utf8");
    const i = src.indexOf("export const onPrePedidoShippingPreOrder = onDocumentCreated(");
    assert.ok(i > 0);
    const block = src.slice(i, src.indexOf(");", i) + 2);
    assert.match(block, /async \(\) => \{\}/);
    assert.ok(!src.includes("onPrePedidoShippingPreOrderTrigger"));
    assert.ok(!src.includes("handlePrePedidoShippingPreOrderCreated"));
    assert.match(src, /export const onPrePedidoShippingExport = onDocumentUpdatedWithAuthContext\(/);
  });

  it("pagamento aprovado cria um item no carrinho com o token da loja e o pacote cotado", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    const fetchImpl = makeFetch();
    const res = await runPaid({ db, fetchImpl });
    assert.equal(res.ok, true);
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
    const posts = fetchImpl.posts();
    assert.equal(posts.length, 1);
    assert.match(posts[0].url, /^https:\/\/melhorenvio\.com\.br\/api\/v2\/me\/cart$/);
    assert.equal(posts[0].auth, `Bearer ${TOKEN_A}`);
    assert.equal(posts[0].body.service, 4);
    assert.deepEqual(posts[0].body.volumes, [ME_PACKAGE]);
    assert.equal(posts[0].body.options.insurance_value, 150);
    const exp = exportDoc(db);
    assert.equal(exp.status, SHIPPING_EXPORT_STATUS.EXPORTED);
    assert.equal(exp.providerShipmentId, "me-cart-1", "ID do provedor persistido no ledger");
    assert.equal(exp.shippingQuoteId, QUOTE_ID);
    const o = orderDoc(db);
    assert.equal(o.shipping.export.providerShipmentId, "me-cart-1");
    assert.equal(o.shipping.price, 15);
    assert.equal(o.shipping.serviceName, "SEDEX");
    assert.equal(o.shipping.carrierName, "Correios");
    assert.equal(o.shipping.deadline, 3);
    assert.equal(o.total, 165, "total intocado");
    assert.equal(o.status, "paid", "status/pagamento intocados");
  });

  it("nenhuma escrita fora do pedido e do ledger de envio (estoque/venda/pagamento)", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    await runPaid({ db, fetchImpl: makeFetch() });
    const allowed = new Set([
      `lojas/${STORE_A}/pre_pedidos/${ORDER}`,
      `lojas/${STORE_A}/shipping_preorders/${shippingExportDocId("melhor_envio", ORDER)}`,
    ]);
    assert.deepEqual(db.writes.filter((p) => !allowed.has(p)), []);
  });

  it("webhook repetido não duplica o envio", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    const fetchImpl = makeFetch();
    await runPaid({ db, fetchImpl });
    await runPaid({ db, fetchImpl });
    await runPaid({ db, fetchImpl });
    assert.equal(fetchImpl.posts().length, 1);
  });

  it("gatilhos concorrentes: um único POST", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    const fetchImpl = makeFetch();
    db.docs.set(`lojas/${STORE_A}/pre_pedidos/${ORDER}`, paidAfter(order()));
    const fire = () => handlePrePedidoShippingExportUpdate({
      db, collectionLojas: "lojas", storeId: STORE_A, orderId: ORDER,
      before: order(), after: paidAfter(order()), createTimeMs: CREATED_AFTER, cutoverMs: CUTOVER_MS, fetchImpl,
    });
    const results = await Promise.all([fire(), fire(), fire(), retryCallable(db, fetchImpl).catch((e) => e)]);
    assert.equal(fetchImpl.posts().length, 1);
    assert.equal(results.filter((r) => r?.status === SHIPPING_EXPORT_STATUS.EXPORTED && r.ok && !r.idempotent).length, 1);
  });

  it("sem marcador do webhook (ou de outra loja/pedido) não exporta", async () => {
    for (const m of [{}, marker({ storeId: STORE_B }), marker({ orderId: "outro" }), marker({ status: "sale_blocked" })]) {
      const db = newDb({ ...storeDocs(), ...m });
      const fetchImpl = makeFetch();
      const res = await runPaid({ db, fetchImpl });
      assert.equal(res.reason, "payment_marker_not_verified");
      assert.equal(fetchImpl.calls.length, 0);
    }
  });

  it("feature flag desligada, corte ausente e pedido histórico não exportam", async () => {
    const off = newDb({ ...storeDocs({ flag: false }), ...marker() });
    const f1 = makeFetch();
    assert.equal((await runPaid({ db: off, fetchImpl: f1 })).reason, "feature_disabled");
    const noCut = newDb({ ...storeDocs(), ...marker() });
    const f2 = makeFetch();
    assert.equal((await runPaid({ db: noCut, fetchImpl: f2, cutoverMs: null })).reason, "cutover_not_configured");
    const hist = newDb({ ...storeDocs(), ...marker() });
    const f3 = makeFetch();
    assert.equal((await runPaid({ db: hist, fetchImpl: f3, createTimeMs: CUTOVER_MS - 1 })).reason, "historical_order");
    assert.equal(f1.calls.length + f2.calls.length + f3.calls.length, 0);
  });

  it("pedido do fluxo antigo (ledger legado ou shippingPreOrder) nunca exporta de novo", async () => {
    const db = newDb({
      ...storeDocs(),
      ...marker(),
      [`lojas/${STORE_A}/shipping_preorders/melhor_envio_${ORDER}`]: { status: "created", providerCartId: "antigo" },
    });
    const fetchImpl = makeFetch();
    assert.equal((await runPaid({ db, fetchImpl })).reason, "legacy_preorder_exists");
    const db2 = newDb({ ...storeDocs(), ...marker() });
    assert.equal((await runPaid({ db: db2, fetchImpl, o: order("melhor_envio", { shippingPreOrder: { status: "created" } }) })).reason, "legacy_preorder_exists");
    assert.equal(fetchImpl.calls.length, 0);
  });

  it("retirada e cancelado não exportam", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    const fetchImpl = makeFetch();
    const retirada = order("melhor_envio");
    retirada.frete = { nome: "Retirada", valor: 0, tipo: "retirada", plataforma: "manual" };
    assert.equal((await runPaid({ db, fetchImpl, o: retirada })).reason, "no_shipment");
    const o = order();
    const cancel = await handlePrePedidoShippingExportUpdate({
      db, collectionLojas: "lojas", storeId: STORE_A, orderId: ORDER,
      before: o, after: { ...o, status: "cancelado" }, createTimeMs: CREATED_AFTER, cutoverMs: CUTOVER_MS, fetchImpl,
    });
    assert.equal(cancel.skipped, true);
    assert.equal(fetchImpl.calls.length, 0);
  });

  describe("confirmação do lojista: só dono/admin da mesma loja", () => {
    const o = order("melhor_envio", { pagamento: "dinheiro", statusPagamento: "aprovado" });
    const after = { ...o, status: "confirmado", vendaId: "venda-1" };
    // Admins por loja (espelha canManageStoreConfigServerSide: ownerUid / members owner|admin).
    const admins = { [STORE_A]: new Set(["owner-a", "admin-a"]), [STORE_B]: new Set(["admin-b"]) };
    const isStoreAdminUid = async (storeId, uid) => admins[storeId]?.has(uid) === true;
    const run = async (authType, authId) => {
      const db = newDb(storeDocs());
      db.docs.set(`lojas/${STORE_A}/pre_pedidos/${ORDER}`, after);
      const fetchImpl = makeFetch();
      const res = await handlePrePedidoShippingExportUpdate({
        db, collectionLojas: "lojas", storeId: STORE_A, orderId: ORDER,
        before: o, after, createTimeMs: CREATED_AFTER, cutoverMs: CUTOVER_MS, fetchImpl,
        authType, authId, isStoreAdminUid,
      });
      return { res, posts: fetchImpl.posts().length, writes: db.writes.length };
    };

    for (const [name, authType, authId, reason] of [
      ["anônimo", "unauthenticated", null, "merchant_confirmation_unauthenticated"],
      ["cliente comum", "unknown", "cliente-1", "merchant_confirmation_not_store_admin"],
      ["autenticado sem papel de admin", "api_key", "vendedor-a", "merchant_confirmation_not_store_admin"],
      ["admin de outra loja", "unknown", "admin-b", "merchant_confirmation_not_store_admin"],
      ["sem identificação do autor", "unknown", null, "merchant_confirmation_actor_unknown"],
      ["evento de sistema", "system", null, "merchant_confirmation_actor_unknown"],
    ]) {
      it(`${name}: não exporta`, async () => {
        const { res, posts, writes } = await run(authType, authId);
        assert.equal(res.reason, reason);
        assert.equal(posts, 0);
        assert.equal(writes, 0);
      });
    }

    for (const [name, authId] of [["dono", "owner-a"], ["admin", "admin-a"]]) {
      it(`${name} da loja: exporta uma vez`, async () => {
        const { res, posts } = await run("unknown", authId);
        assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
        assert.equal(posts, 1);
      });
    }

    it("backend (Admin SDK / service account) é confiável; erro na checagem nega", async () => {
      const { res } = await run("service_account", "sa@project.iam");
      assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
      const denied = await authorizeMerchantConfirmation({
        authType: "unknown", authId: "owner-a", storeId: STORE_A, isStoreAdminUid: async () => { throw new Error("x"); },
      });
      assert.equal(denied.ok, false);
    });

    it("index.js passa authId e a checagem de admin por uid ao trigger", () => {
      const src = readFileSync(new URL("../index.js", import.meta.url), "utf8");
      const i = src.indexOf("export const onPrePedidoShippingExport = onDocumentUpdatedWithAuthContext(");
      const block = src.slice(i, src.indexOf("export const onPrePedidoClienteEmail", i));
      assert.match(block, /authId: event\.authId \?\? null/);
      assert.match(block, /isStoreAdminUid: \(storeId, uid\) => canManageStoreConfigServerSide\(\{\s*lojaId: storeId, uid,/);
    });
  });

  it("rules: cliente não confirma pedido nem grava estado de envio", () => {
    const rules = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");
    const i = rules.indexOf("match /pre_pedidos/{pedidoId}");
    const block = rules.slice(i, rules.indexOf("}", rules.indexOf("allow delete", i)));
    assert.match(block, /allow update: if \(isStoreAdmin\(lojaId\)\s*\|\| \(resource\.data\.lojaId == lojaId\s*&& isValidPrePedidoGovernancaSubstituicao\(\)\)\)/);
    const gov = rules.slice(rules.indexOf("function isValidPrePedidoGovernancaSubstituicao"));
    assert.match(gov, /hasOnly\(\['governancaStatus', 'substituidoPor', 'substituidoEm', 'dataAtualizacao'\]\)/);
    const create = rules.slice(rules.indexOf("function isValidPrePedidoCreate"), rules.indexOf("function isValidPrePedidoGovernancaSubstituicao"));
    assert.match(create, /!request\.resource\.data\.keys\(\)\.hasAny\(\['shipping', 'shippingPreOrder', 'shippingModelVersion'\]\)/);
    assert.match(rules, /match \/shipping_preorders\/\{shippingPreOrderId\} \{[^}]*allow create, update, delete: if false;/);
  });

  it("tenant A usa só o token de A; loja sem conta não usa token de outra", async () => {
    const db = newDb({ ...storeDocs(), ...storeDocs({ storeId: STORE_B, token: TOKEN_B }), ...marker() });
    const fetchImpl = makeFetch();
    await runPaid({ db, fetchImpl });
    assert.ok(fetchImpl.calls.length > 0);
    assert.ok(fetchImpl.calls.every((c) => c.auth === `Bearer ${TOKEN_A}`));
    assert.ok(!db.reads.some((p) => p.startsWith(`lojas/${STORE_B}/`)));

    const dbNoAccount = newDb({ ...storeDocs({ token: null }), ...storeDocs({ storeId: STORE_B, token: TOKEN_B }), ...marker() });
    const f2 = makeFetch();
    const res = await runPaid({ db: dbNoAccount, fetchImpl: f2 });
    assert.equal(res.lastErrorCode, SHIPPING_EXPORT_ERROR.PROVIDER_ACCOUNT_NOT_CONNECTED);
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.FAILED);
    assert.equal(f2.calls.length, 0);
  });

  const tampered = [
    ["preço adulterado", (o) => ({ ...o, frete: { ...o.frete, valor: 1 }, total: 151 }), SHIPPING_QUOTE_ERROR.PRICE_MISMATCH],
    ["serviço trocado", (o) => ({ ...o, frete: { ...o.frete, service_id: 1 } }), SHIPPING_QUOTE_ERROR.SERVICE_MISMATCH],
    ["outro CEP", (o) => ({ ...o, cliente: { ...o.cliente, endereco: { ...o.cliente.endereco, cep: "01001000" } } }), SHIPPING_QUOTE_ERROR.DESTINATION_MISMATCH],
    ["itens/peso alterados", (o) => ({ ...o, itens: [{ productId: "p1", nome: "X", quantidade: 9, precoUnitario: 1 }] }), SHIPPING_QUOTE_ERROR.ITEMS_MISMATCH],
    ["sem recibo", (o) => ({ ...o, frete: { ...o.frete, shippingQuoteId: undefined } }), SHIPPING_QUOTE_ERROR.MISSING],
  ];
  for (const [name, mutate, code] of tampered) {
    it(`frete adulterado (${name}) falha sem chamar o provedor`, async () => {
      const db = newDb({ ...storeDocs(), ...marker() });
      const fetchImpl = makeFetch();
      const res = await runPaid({ db, fetchImpl, o: mutate(order()) });
      assert.equal(res.status, SHIPPING_EXPORT_STATUS.FAILED);
      assert.equal(res.lastErrorCode, code);
      assert.equal(fetchImpl.calls.length, 0);
    });
  }

  it("recibo de outra loja ou expirado falha sem chamar o provedor", async () => {
    const other = newDb({ ...storeDocs(), ...marker() });
    other.docs.delete(`lojas/${STORE_A}/shipping_quotes/${RECEIPT}`);
    Object.entries(receiptDocs({ storeId: STORE_B })).forEach(([k, v]) => other.docs.set(k, v));
    const f1 = makeFetch();
    assert.equal((await runPaid({ db: other, fetchImpl: f1 })).lastErrorCode, SHIPPING_QUOTE_ERROR.NOT_FOUND);
    const expired = newDb({ ...storeDocs(), ...marker() });
    const f2 = makeFetch();
    const res = await runPaid({ db: expired, fetchImpl: f2, createTimeMs: CREATED_AFTER + 61 * 60_000 });
    assert.equal(res.lastErrorCode, SHIPPING_QUOTE_ERROR.EXPIRED);
    assert.equal(f1.calls.length + f2.calls.length, 0);
  });

  it("estado/ID de envio forjado pelo cliente no pedido é ignorado", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    const fetchImpl = makeFetch();
    const forged = order("melhor_envio", {
      shipping: { export: { status: "exported", providerShipmentId: "forjado", operationId: "x" }, price: 0 },
    });
    const res = await runPaid({ db, fetchImpl, o: forged });
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
    assert.equal(fetchImpl.posts().length, 1);
    assert.equal(exportDoc(db).providerShipmentId, "me-cart-1");
    assert.equal(orderDoc(db).shipping.export.providerShipmentId, "me-cart-1");
    assert.equal(orderDoc(db).shipping.price, 15, "preço do resumo vem do recibo");
  });

  it("remetente não cadastrado falha sem chamar o provedor", async () => {
    const db = newDb({ ...storeDocs({ sender: null }), ...marker() });
    const fetchImpl = makeFetch();
    assert.equal((await runPaid({ db, fetchImpl })).lastErrorCode, SHIPPING_EXPORT_ERROR.SENDER_DATA_REQUIRED);
    assert.equal(fetchImpl.calls.length, 0);
  });

  for (const [status, code, final] of [
    [401, SHIPPING_EXPORT_ERROR.PROVIDER_AUTH_FAILED, SHIPPING_EXPORT_STATUS.FAILED],
    [403, SHIPPING_EXPORT_ERROR.PROVIDER_AUTH_FAILED, SHIPPING_EXPORT_STATUS.FAILED],
    [422, SHIPPING_EXPORT_ERROR.PROVIDER_VALIDATION_FAILED, SHIPPING_EXPORT_STATUS.FAILED],
    [429, SHIPPING_EXPORT_ERROR.PROVIDER_RATE_LIMITED, SHIPPING_EXPORT_STATUS.FAILED],
    [500, SHIPPING_EXPORT_ERROR.PROVIDER_UNAVAILABLE, SHIPPING_EXPORT_STATUS.UNKNOWN],
    [503, SHIPPING_EXPORT_ERROR.PROVIDER_UNAVAILABLE, SHIPPING_EXPORT_STATUS.UNKNOWN],
  ]) {
    it(`POST ${status} → ${final} (${code}) sem expor resposta`, async () => {
      const db = newDb({ ...storeDocs(), ...marker() });
      const fetchImpl = makeFetch({ post: { status, body: { message: "segredo do provedor", token: "x" } } });
      const res = await runPaid({ db, fetchImpl });
      assert.equal(res.status, final);
      assert.equal(res.lastErrorCode, code);
      assert.ok(!JSON.stringify(exportDoc(db)).includes("segredo do provedor"));
      assert.ok(!JSON.stringify(orderDoc(db).shipping).includes("segredo do provedor"));
    });
  }

  it("timeout e 2xx sem id ficam incertos (unknown); falha de DNS é falha definitiva", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    assert.equal((await runPaid({ db, fetchImpl: makeFetch({ throwOnPost: timeoutError() }) })).status, SHIPPING_EXPORT_STATUS.UNKNOWN);
    const db2 = newDb({ ...storeDocs(), ...marker() });
    assert.equal((await runPaid({ db: db2, fetchImpl: makeFetch({ post: { status: 200, body: "<html>" } }) })).status, SHIPPING_EXPORT_STATUS.UNKNOWN);
    const db3 = newDb({ ...storeDocs(), ...marker() });
    const res = await runPaid({ db: db3, fetchImpl: makeFetch({ throwOnPost: dnsError() }) });
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.FAILED);
    assert.equal(res.lastErrorCode, SHIPPING_EXPORT_ERROR.PROVIDER_UNREACHABLE);
  });
});

describe("resultado incerto, retry e idempotência", () => {
  async function seedUnknown(extraDocs = {}) {
    const db = newDb({ ...storeDocs(), ...marker(), ...extraDocs });
    await runPaid({ db, fetchImpl: makeFetch({ throwOnPost: timeoutError() }) });
    assert.equal(exportDoc(db).status, SHIPPING_EXPORT_STATUS.UNKNOWN);
    return db;
  }

  it("após timeout, nenhum gatilho automático faz novo POST", async () => {
    const db = await seedUnknown();
    const fetchImpl = makeFetch();
    await runPaid({ db, fetchImpl });
    const auto = await exportShippingOrder({
      db, collectionLojas: "lojas", storeId: STORE_A, orderId: ORDER, order: orderDoc(db),
      orderCreateTimeMs: CREATED_AFTER, trigger: SHIPPING_EXPORT_TRIGGER.MERCHANT_CONFIRMED, fetchImpl,
    });
    assert.equal(auto.reason, "already_attempted");
    assert.equal(fetchImpl.calls.length, 0);
  });

  it("retry do lojista sem decisão explícita é recusado (sem POST)", async () => {
    const db = await seedUnknown();
    const fetchImpl = makeFetch();
    await assert.rejects(retryCallable(db, fetchImpl), (e) => e.code === "failed-precondition"
      && e.details?.code === "SHIPPING_EXPORT_RESOLUTION_REQUIRED");
    const direct = await exportShippingOrder({
      db, collectionLojas: "lojas", storeId: STORE_A, orderId: ORDER, order: orderDoc(db),
      orderCreateTimeMs: CREATED_AFTER, trigger: SHIPPING_EXPORT_TRIGGER.MERCHANT_RETRY, fetchImpl,
    });
    assert.equal(direct.reason, "uncertain_requires_merchant_resolution");
    assert.equal(fetchImpl.calls.length, 0);
    await assert.rejects(retryCallable(db, fetchImpl, "qualquer"), (e) => e.code === "invalid-argument");
  });

  it("lojista confirma que já está no carrinho → exportado manualmente, sem POST", async () => {
    const db = await seedUnknown();
    const fetchImpl = makeFetch();
    const res = await retryCallable(db, fetchImpl, SHIPPING_EXPORT_RESOLUTION.ALREADY_IN_CART);
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
    assert.equal(fetchImpl.calls.length, 0);
    const exp = exportDoc(db);
    assert.equal(exp.reconciledManually, true);
    assert.equal(exp.providerShipmentId, null);
    assert.equal(exp.resolvedByUid, "uid-1");
  });

  it("lojista confirma que não está no carrinho → exatamente um POST", async () => {
    const db = await seedUnknown();
    const fetchImpl = makeFetch();
    const res = await retryCallable(db, fetchImpl, SHIPPING_EXPORT_RESOLUTION.NOT_IN_CART);
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
    assert.equal(fetchImpl.posts().length, 1);
    assert.equal(exportDoc(db).attempts, 2);
    assert.equal(exportDoc(db).providerShipmentId, "me-cart-1");
  });

  it("exportação travada (lease vencido) é tratada como incerta", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    db.docs.set(`lojas/${STORE_A}/pre_pedidos/${ORDER}`, paidAfter(order()));
    db.docs.set(`lojas/${STORE_A}/shipping_preorders/${shippingExportDocId("melhor_envio", ORDER)}`, {
      status: SHIPPING_EXPORT_STATUS.EXPORTING,
      leaseUntil: Timestamp.fromMillis(Date.now() - 1000),
    });
    const fetchImpl = makeFetch();
    await assert.rejects(retryCallable(db, fetchImpl), (e) => e.details?.code === "SHIPPING_EXPORT_RESOLUTION_REQUIRED");
    assert.equal(fetchImpl.calls.length, 0);
  });

  it("exportação em andamento (lease ativo) não cria outra", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    db.docs.set(`lojas/${STORE_A}/pre_pedidos/${ORDER}`, paidAfter(order()));
    db.docs.set(`lojas/${STORE_A}/shipping_preorders/${shippingExportDocId("melhor_envio", ORDER)}`, {
      status: SHIPPING_EXPORT_STATUS.EXPORTING,
      leaseUntil: Timestamp.fromMillis(Date.now() + 60_000),
    });
    const fetchImpl = makeFetch();
    await assert.rejects(retryCallable(db, fetchImpl), (e) => e.code === "failed-precondition");
    const res = await exportShippingOrder({
      db, collectionLojas: "lojas", storeId: STORE_A, orderId: ORDER, order: orderDoc(db),
      orderCreateTimeMs: CREATED_AFTER, trigger: SHIPPING_EXPORT_TRIGGER.MERCHANT_RETRY, fetchImpl,
    });
    assert.equal(res.reason, "export_in_progress");
    assert.equal(fetchImpl.calls.length, 0);
  });

  it("falha definitiva: gatilho automático não repete; retry do lojista sim", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    await runPaid({ db, fetchImpl: makeFetch({ post: { status: 429, body: {} } }) });
    const auto = makeFetch();
    await runPaid({ db, fetchImpl: auto });
    assert.equal(auto.calls.length, 0);
    const manual = makeFetch();
    const res = await retryCallable(db, manual);
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
    assert.equal(manual.posts().length, 1);
    assert.equal(exportDoc(db).attempts, 2);
  });

  const secretsPath = `lojas/${STORE_A}/config/fretes_secrets`;
  const turnFlagOff = (db) => {
    const s = db.docs.get(secretsPath);
    db.docs.set(secretsPath, { ...s, automation: { ...s.automation, shippingAutoExportMelhorEnvio: false } });
  };
  async function seedFailedThenFlagOff() {
    const db = newDb({ ...storeDocs(), ...marker() });
    await runPaid({ db, fetchImpl: makeFetch({ post: { status: 429, body: {} } }) });
    assert.equal(exportDoc(db).status, SHIPPING_EXPORT_STATUS.FAILED);
    turnFlagOff(db);
    return db;
  }

  it("flag desligada: retry do lojista de falha definitiva faz exatamente um POST e não liga a flag", async () => {
    const db = await seedFailedThenFlagOff();
    const fetchImpl = makeFetch();
    const res = await retryCallable(db, fetchImpl);
    assert.equal(res.ok, true);
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
    assert.equal(fetchImpl.posts().length, 1);
    assert.equal(exportDoc(db).attempts, 2);
    assert.equal(exportDoc(db).trigger, SHIPPING_EXPORT_TRIGGER.MERCHANT_RETRY);
    assert.equal(db.docs.get(secretsPath).automation.shippingAutoExportMelhorEnvio, false);
    const again = makeFetch();
    await assert.rejects(retryCallable(db, again), (e) => e.details?.code === "SHIPPING_EXPORT_NOT_RETRYABLE");
    assert.equal(again.calls.length, 0);
  });

  it("flag desligada: gatilhos automáticos continuam sem exportar", async () => {
    const db = await seedFailedThenFlagOff();
    const fetchImpl = makeFetch();
    assert.equal((await runPaid({ db, fetchImpl })).reason, "feature_disabled");
    const confirmed = await exportShippingOrder({
      db, collectionLojas: "lojas", storeId: STORE_A, orderId: ORDER, order: orderDoc(db),
      orderCreateTimeMs: CREATED_AFTER, trigger: SHIPPING_EXPORT_TRIGGER.MERCHANT_CONFIRMED, fetchImpl,
    });
    assert.equal(confirmed.reason, "feature_disabled");
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(exportDoc(db).attempts, 1);
  });

  it("flag desligada: pedido nunca exportado não pode ser enviado pelo retry", async () => {
    const db = newDb({ ...storeDocs({ flag: false }), ...marker() });
    db.docs.set(`lojas/${STORE_A}/pre_pedidos/${ORDER}`, paidAfter(order()));
    const fetchImpl = makeFetch();
    await assert.rejects(retryCallable(db, fetchImpl), (e) => e.details?.code === "SHIPPING_EXPORT_NOT_RETRYABLE");
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(exportDoc(db), undefined);
  });

  it("flag desligada: remetente ambíguo continua bloqueado antes do POST", async () => {
    const db = await seedFailedThenFlagOff();
    const s = db.docs.get(secretsPath);
    db.docs.set(secretsPath, { ...s, sender: { ...s.sender, document: "52998224725", companyDocument: "11222333000181", personType: undefined } });
    const fetchImpl = makeFetch();
    const res = await retryCallable(db, fetchImpl);
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, SHIPPING_EXPORT_ERROR.SENDER_IDENTITY_AMBIGUOUS);
    assert.equal(fetchImpl.calls.length, 0);
  });

  it("já exportado → retry recusado e nenhuma chamada", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    await runPaid({ db, fetchImpl: makeFetch() });
    const fetchImpl = makeFetch();
    await assert.rejects(retryCallable(db, fetchImpl), (e) => e.code === "failed-precondition");
    const res = await exportShippingOrder({
      db, collectionLojas: "lojas", storeId: STORE_A, orderId: ORDER, order: orderDoc(db),
      orderCreateTimeMs: CREATED_AFTER, trigger: SHIPPING_EXPORT_TRIGGER.MERCHANT_RETRY, fetchImpl,
    });
    assert.equal(res.idempotent, true);
    assert.equal(fetchImpl.calls.length, 0);
  });
});

describe("SuperFrete", () => {
  it("contrato de exportação não verificado: produção falha fechado, sem chamada", async () => {
    assert.equal(SUPERFRETE_MASTERPALM_EXPORT_CONTRACT_VERIFIED, false);
    const db = newDb({ ...storeDocs({ provider: "superfrete", token: TOKEN_A, sandbox: false }), ...marker() });
    const fetchImpl = makeFetch();
    const res = await runPaid({ db, fetchImpl, o: order("superfrete") });
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.FAILED);
    assert.equal(res.lastErrorCode, SHIPPING_EXPORT_ERROR.PROVIDER_EXPORT_CONTRACT_NOT_VERIFIED);
    assert.equal(fetchImpl.calls.length, 0);
  });

  it("token de sandbox também não exporta enquanto o contrato não for verificado", async () => {
    const db = newDb({ ...storeDocs({ provider: "superfrete", token: TOKEN_A, sandbox: true }), ...marker() });
    const fetchImpl = makeFetch({ post: { status: 200, body: { id: "sf-1" } } });
    const res = await runPaid({ db, fetchImpl, o: order("superfrete") });
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.FAILED);
    assert.equal(res.lastErrorCode, SHIPPING_EXPORT_ERROR.PROVIDER_EXPORT_CONTRACT_NOT_VERIFIED);
    assert.equal(fetchImpl.calls.length, 0);
  });

  const sfShippingOrder = () => buildShippingOrder({
    order: order("superfrete"), storeId: STORE_A, orderId: ORDER, provider: "superfrete", sender: SENDER,
    quote: {
      provider: "superfrete", shippingQuoteId: QUOTE_ID, serviceId: "1", serviceName: "PAC",
      quotedPrice: 15, chargedPrice: 15, insuranceValue: 150,
      providerPackage: { height: 10, width: 20, length: 30, weight: 0.45 },
    },
  }).shippingOrder;

  it("homologação (contrato verificado só no teste): POST /api/v0/cart com serviço e pacote cotados", async () => {
    const fetchImpl = makeFetch({ post: { status: 200, body: { id: "sf-1" } } });
    const res = await exportSuperFrete({
      shippingOrder: sfShippingOrder(), credentials: { token: TOKEN_A, sandbox: true }, fetchImpl, contractVerified: true,
    });
    assert.equal(res.outcome, "exported");
    const posts = fetchImpl.posts();
    assert.equal(posts.length, 1);
    assert.match(posts[0].url, /^https:\/\/sandbox\.superfrete\.com\/api\/v0\/cart$/);
    assert.equal(posts[0].body.service, 1);
    assert.deepEqual(posts[0].body.volume, { height: 10, width: 20, length: 30, weight: 0.45 });
    assert.equal(posts[0].body.tag, "shipping:superfrete:loja-a:pedido-1");
  });

  it("homologação: resposta inválida vira incerto (sem novo POST)", async () => {
    const fetchImpl = makeFetch({ post: { status: 502, body: "<html>" } });
    const res = await exportSuperFrete({
      shippingOrder: sfShippingOrder(), credentials: { token: TOKEN_A, sandbox: true }, fetchImpl, contractVerified: true,
    });
    assert.equal(res.outcome, "unknown");
    assert.equal(fetchImpl.posts().length, 1);
  });

  it("flag SuperFrete não pode ser ligada; desligar é permitido", async () => {
    const db = newDb();
    await assert.rejects(
      handlers(db, { data: { lojaId: STORE_A, flags: { superFrete: true } } }).shippingSaveAutomationConfig(),
      (e) => e.code === "failed-precondition" && e.details?.code === SHIPPING_EXPORT_ERROR.PROVIDER_EXPORT_CONTRACT_NOT_VERIFIED,
    );
    assert.equal(db.writes.length, 0);
    await handlers(db, { data: { lojaId: STORE_A, flags: { superFrete: false, melhorEnvio: false } } }).shippingSaveAutomationConfig();
    const saved = db.docs.get(`lojas/${STORE_A}/config/fretes_secrets`);
    assert.equal(saved.automation.shippingAutoExportSuperFrete, false);
    assert.equal(saved.automation.shippingAutoExportMelhorEnvio, false);
  });
});

describe("logs sem PII", () => {
  it("SHIPPING_EXPORT não contém nome, CEP, CPF, endereço, telefone ou token", async () => {
    const lines = [];
    const orig = console.log;
    console.log = (...a) => lines.push(a.join(" "));
    try {
      const db = newDb({ ...storeDocs(), ...marker() });
      await runPaid({ db, fetchImpl: makeFetch() });
      const db2 = newDb({ ...storeDocs(), ...marker() });
      await runPaid({ db: db2, fetchImpl: makeFetch({ post: { status: 422, body: {} } }) });
    } finally {
      console.log = orig;
    }
    const out = lines.join("\n");
    assert.match(out, /"event":"SHIPPING_EXPORT"/);
    for (const forbidden of ["Maria", "20040020", "98765432100", "Rio Branco", "11977776666", TOKEN_A, STORE_A, ORDER]) {
      assert.ok(!out.includes(forbidden), `log contém ${forbidden}`);
    }
  });
});

describe("callables do lojista", () => {
  it("salvar configuração exige admin da loja", async () => {
    const db = newDb();
    await assert.rejects(
      handlers(db, { allowed: false, data: { lojaId: STORE_A, flags: { melhorEnvio: true } } }).shippingSaveAutomationConfig(),
      (e) => e.code === "permission-denied",
    );
    assert.equal(db.writes.length, 0);
  });

  it("retry exige admin da loja (cliente não dispara exportação)", async () => {
    const db = await (async () => {
      const d = newDb({ ...storeDocs(), ...marker() });
      await runPaid({ db: d, fetchImpl: makeFetch({ post: { status: 422, body: {} } }) });
      return d;
    })();
    const fetchImpl = makeFetch();
    await assert.rejects(
      handlers(db, { allowed: false, data: { lojaId: STORE_A, orderId: ORDER }, fetchImpl }).retryShippingExport(),
      (e) => e.code === "permission-denied",
    );
    assert.equal(fetchImpl.calls.length, 0);
  });

  it("remetente incompleto é rejeitado; documento mascarado não sobrescreve; IE salva", async () => {
    const db = newDb();
    await assert.rejects(
      handlers(db, { data: { lojaId: STORE_A, sender: { ...SENDER, city: "" } } }).shippingSaveAutomationConfig(),
      (e) => e.code === "invalid-argument",
    );
    await handlers(db, { data: { lojaId: STORE_A, sender: { ...SENDER, stateRegister: "isento" }, flags: { melhorEnvio: true } } }).shippingSaveAutomationConfig();
    await handlers(db, { data: { lojaId: STORE_A, sender: { ...SENDER, companyDocument: "••••0190" } } }).shippingSaveAutomationConfig();
    const saved = db.docs.get(`lojas/${STORE_A}/config/fretes_secrets`);
    assert.equal(saved.sender.companyDocument, "12345678000190");
    assert.equal(saved.sender.stateRegister, "ISENTO");
    assert.equal(saved.automation.shippingAutoExportMelhorEnvio, true);
    const cfg = await handlers(db, { data: { lojaId: STORE_A } }).shippingGetAutomationConfig();
    assert.equal(cfg.flags.melhorEnvio, true);
    assert.equal(cfg.flags.superFrete, false);
    assert.equal(cfg.superFreteExportContractVerified, false);
    assert.equal(cfg.sender.companyDocumentMasked, "••••0190");
    assert.equal(cfg.senderComplete, true);
    assert.ok(!JSON.stringify(cfg).includes("12345678000190"));
  });

  it("retry só para falha/incerto e pedido confirmado", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    db.docs.set(`lojas/${STORE_A}/pre_pedidos/${ORDER}`, order());
    await assert.rejects(retryCallable(db, makeFetch()), (e) => e.code === "failed-precondition");
    await runPaid({ db, fetchImpl: makeFetch({ post: { status: 429, body: {} } }) });
    const fetchImpl = makeFetch();
    const res = await retryCallable(db, fetchImpl);
    assert.equal(res.ok, true);
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
    assert.equal(fetchImpl.posts().length, 1);
  });

  it("retry ignora shipping.export forjado no pedido (estado vem do ledger)", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    db.docs.set(`lojas/${STORE_A}/pre_pedidos/${ORDER}`, order("melhor_envio", {
      status: "paid",
      paymentId: "pay-1",
      shipping: { export: { status: SHIPPING_EXPORT_STATUS.FAILED } },
    }));
    const fetchImpl = makeFetch();
    await assert.rejects(retryCallable(db, fetchImpl), (e) => e.code === "failed-precondition");
    for (const forged of [SHIPPING_EXPORT_STATUS.UNKNOWN, SHIPPING_EXPORT_STATUS.EXPORTING]) {
      db.docs.set(`lojas/${STORE_A}/pre_pedidos/${ORDER}`, { ...orderDoc(db), shipping: { export: { status: forged } } });
      await assert.rejects(
        retryCallable(db, fetchImpl, SHIPPING_EXPORT_RESOLUTION.NOT_IN_CART),
        (e) => e.code === "failed-precondition",
      );
    }
    assert.equal(fetchImpl.posts().length, 0);
  });
});

// ---------------------------------------------------------------------------
// Melhor Envio — 422 seguro e checagem do carrinho antes do POST
// ---------------------------------------------------------------------------

const PII = ["Maria", "Cliente", "98765432100", "20040020", "Rio Branco", "11977776666", "maria@example.com", "12345678000190"];
const assertNoPii = (value, label) => {
  const s = JSON.stringify(value ?? null);
  for (const forbidden of [...PII, TOKEN_A]) assert.ok(!s.includes(forbidden), `${label} contém ${forbidden}`);
};

function meBody({ o = order(), sender = SENDER } = {}) {
  const quote = {
    provider: "melhor_envio", shippingQuoteId: QUOTE_ID, serviceId: "4", serviceName: "SEDEX",
    carrierName: "Correios", quotedPrice: 15, chargedPrice: 15, deadlineDays: 3,
    insuranceValue: 150, providerPackage: ME_PACKAGE,
  };
  const built = buildShippingOrder({ order: o, storeId: STORE_A, orderId: ORDER, provider: "melhor_envio", sender, quote });
  assert.equal(built.ok, true);
  return buildMelhorEnvioCartRequest(built.shippingOrder);
}

describe("Melhor Envio — resposta 422 segura", () => {
  const fieldErrors = {
    message: "The given data was invalid.",
    errors: {
      "to.address": ["O campo to.address (Rio Branco) é inválido."],
      "to.document": ["CPF 98765432100 inválido para Maria Cliente."],
    },
  };

  it("422 com erros por campo: guarda só caminhos, contagem e classe", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    const res = await runPaid({ db, fetchImpl: makeFetch({ post: { status: 422, body: fieldErrors } }) });
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.FAILED);
    assert.equal(res.lastErrorCode, SHIPPING_EXPORT_ERROR.PROVIDER_VALIDATION_FAILED);
    const details = exportDoc(db).lastErrorDetails;
    assert.deepEqual(details, {
      source: "provider",
      httpStatus: 422,
      providerErrorCode: null,
      fieldPaths: ["to.address", "to.document"],
      errorCount: 2,
      errorClass: "field_validation",
      providerMessageClass: "fields",
    });
    assertNoPii(exportDoc(db), "ledger");
    assertNoPii(orderDoc(db).shipping, "pedido.shipping");
    assert.equal(orderDoc(db).shipping.export.lastErrorDetails, undefined, "detalhes só no ledger");
  });

  it("formato documentado {error: {volumes: [[...]]}} vira caminho 'volumes'", () => {
    const s = summarizeProviderValidationError(422, JSON.stringify({
      error: { volumes: [["Peso do pacote 1 não informado", "Altura do pacote 1 não informada"]] },
    }));
    assert.deepEqual(s.fieldPaths, ["volumes"]);
    assert.equal(s.errorCount, 2);
    assert.equal(s.errorClass, "field_validation");
  });

  it("caminhos indexados e aninhados são aceitos; chaves com dados pessoais são descartadas", () => {
    const s = summarizeProviderValidationError(422, JSON.stringify({
      code: "VALIDATION_ERROR",
      errors: {
        "products.0.unitary_value": ["x"],
        "options.invoice.key": ["x"],
        from: { state_register: ["x"] },
        "Maria Cliente": ["x"],
        "98765432100": ["x"],
        "to.maria@example.com": ["x"],
        "to.12345678": ["x"],
      },
    }));
    assert.deepEqual(s.fieldPaths, ["from.state_register", "options.invoice.key", "products.0.unitary_value"]);
    assert.equal(s.providerErrorCode, "VALIDATION_ERROR");
    assert.equal(s.errorCount, 7, "conta todos os erros, mesmo os de caminho descartado");
    assertNoPii(s, "resumo");
  });

  it("422 genérico (sem campos estruturados): só o código e classe genérica", async () => {
    for (const body of ['{"error":"Houve um erro ao salvar Maria Cliente."}', "<html>erro</html>", { message: "Erro em Rio Branco" }]) {
      const db = newDb({ ...storeDocs(), ...marker() });
      const res = await runPaid({ db, fetchImpl: makeFetch({ post: { status: 422, body } }) });
      assert.equal(res.lastErrorCode, SHIPPING_EXPORT_ERROR.PROVIDER_VALIDATION_FAILED);
      const d = exportDoc(db).lastErrorDetails;
      assert.equal(d.errorClass, "generic");
      assert.equal(d.providerMessageClass, "generic");
      assert.deepEqual(d.fieldPaths, []);
      assert.equal(d.httpStatus, 422);
      assertNoPii(exportDoc(db), "ledger");
    }
  });

  it("código do provedor inseguro não é guardado", () => {
    assert.equal(summarizeProviderValidationError(422, '{"code":"maria@example.com","errors":{}}').providerErrorCode, null);
    assert.equal(summarizeProviderValidationError(422, '{"code":"98765432100"}').providerErrorCode, null);
  });

  it("outros status não guardam detalhes; log tem só caminhos, sem PII nem token", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    await runPaid({ db, fetchImpl: makeFetch({ post: { status: 401, body: fieldErrors } }) });
    assert.equal(exportDoc(db).lastErrorDetails, null);

    const lines = [];
    const orig = console.log;
    console.log = (...a) => lines.push(a.join(" "));
    try {
      const db2 = newDb({ ...storeDocs(), ...marker() });
      await runPaid({ db: db2, fetchImpl: makeFetch({ post: { status: 422, body: fieldErrors } }) });
    } finally {
      console.log = orig;
    }
    const out = lines.join("\n");
    assert.match(out, /"rejectedFields":\["to\.address","to\.document"\]/);
    assert.match(out, /"errorCount":2/);
    for (const forbidden of [...PII, TOKEN_A, STORE_A, ORDER, "Rio Branco", "inválido"]) {
      assert.ok(!out.includes(forbidden), `log contém ${forbidden}`);
    }
  });

  it("export bem-sucedido após falha limpa os detalhes", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    await runPaid({ db, fetchImpl: makeFetch({ post: { status: 422, body: fieldErrors } }) });
    assert.ok(exportDoc(db).lastErrorDetails);
    assert.equal(exportDoc(db).addressCorrectionRequired, true);
    const cur = orderDoc(db);
    db.docs.set(`lojas/${STORE_A}/pre_pedidos/${ORDER}`, {
      ...cur, cliente: { ...cur.cliente, endereco: { ...cur.cliente.endereco, rua: "Avenida Rio Branco" } },
    });
    await retryCallable(db, makeFetch());
    assert.equal(exportDoc(db).status, SHIPPING_EXPORT_STATUS.EXPORTED);
    assert.equal(exportDoc(db).lastErrorDetails, null);
  });
});

describe("Melhor Envio — checagem do carrinho antes do POST", () => {
  it("payload padrão (declaração de conteúdo) passa", () => {
    assert.deepEqual(validateMelhorEnvioCartRequest(meBody()), { ok: true });
  });

  it("não comercial: invoice presente ou IE preenchida (≠ ISENTO) viola o contrato", () => {
    const withInvoice = meBody();
    withInvoice.options.invoice = { key: "1".repeat(44) };
    assert.deepEqual(validateMelhorEnvioCartRequest(withInvoice).fieldPaths, ["options.invoice"]);
    const withIe = meBody();
    withIe.from.state_register = "123456789";
    const r = validateMelhorEnvioCartRequest(withIe);
    assert.equal(r.rule, "provider_contract");
    assert.equal(r.code, SHIPPING_EXPORT_ERROR.SENDER_DATA_REQUIRED);
    assert.deepEqual(r.fieldPaths, ["from.state_register"]);
    const isento = meBody();
    isento.from.state_register = "ISENTO";
    assert.equal(validateMelhorEnvioCartRequest(isento).ok, true);
  });

  it("comercial: chave da NF (44 dígitos) e IE obrigatórias", () => {
    const nf = meBody({
      o: order("melhor_envio", { notaFiscal: { chave: "1".repeat(44) } }),
      sender: { ...SENDER, shippingDocument: "nota_fiscal", stateRegister: "123456789" },
    });
    assert.equal(nf.options.non_commercial, false);
    assert.equal(validateMelhorEnvioCartRequest(nf).ok, true);
    const semChave = structuredClone(nf);
    delete semChave.options.invoice;
    assert.deepEqual(validateMelhorEnvioCartRequest(semChave).fieldPaths, ["options.invoice.key"]);
    const semIe = structuredClone(nf);
    semIe.from.state_register = "ISENTO";
    assert.deepEqual(validateMelhorEnvioCartRequest(semIe).fieldPaths, ["from.state_register"]);
  });

  it("products obrigatório e completo (DC-e)", () => {
    const empty = meBody();
    empty.products = [];
    assert.deepEqual(validateMelhorEnvioCartRequest(empty).fieldPaths, ["products"]);
    const bad = meBody();
    bad.products[0] = { name: " ", quantity: "0", unitary_value: "abc" };
    const r = validateMelhorEnvioCartRequest(bad);
    assert.equal(r.code, SHIPPING_EXPORT_ERROR.PROVIDER_PAYLOAD_INVALID);
    assert.deepEqual(r.fieldPaths, ["products.0.name", "products.0.quantity", "products.0.unitary_value"]);
  });

  it("volumes: dimensões inteiras, peso > 0 e volume único nos Correios", () => {
    const b = meBody();
    b.volumes = [{ height: 1.5, width: 20, length: 30, weight: 0 }];
    assert.deepEqual(validateMelhorEnvioCartRequest(b).fieldPaths, ["volumes.0.height", "volumes.0.weight"]);
    const multi = meBody();
    multi.service = 17;
    multi.volumes = [ME_PACKAGE, ME_PACKAGE].map((p) => ({ height: p.height, width: p.width, length: p.length, weight: p.weight }));
    assert.deepEqual(validateMelhorEnvioCartRequest(multi).fieldPaths, ["volumes"]);
  });

  it("campos obrigatórios de remetente/destinatário e documento PF/PJ", () => {
    const b = meBody();
    delete b.to.district;
    b.to.document = undefined;
    const r = validateMelhorEnvioCartRequest(b);
    assert.equal(r.code, SHIPPING_EXPORT_ERROR.RECIPIENT_DATA_INCOMPLETE);
    assert.deepEqual(r.fieldPaths, ["to.district", "to.document"]);
    const cep = meBody();
    cep.to.postal_code = "2004";
    assert.deepEqual(validateMelhorEnvioCartRequest(cep).fieldPaths, ["to.postal_code"]);
  });

  it("UF precisa corresponder ao CEP (regra documentada do carrinho)", () => {
    const b = meBody();
    b.to.state_abbr = "SP";
    const r = validateMelhorEnvioCartRequest(b);
    assert.equal(r.rule, "provider_contract");
    assert.deepEqual(r.fieldPaths, ["to.state_abbr"]);
    assert.equal(cepMatchesUf("20040020", "RJ"), true);
    assert.equal(cepMatchesUf("01310100", "SP"), true);
    assert.equal(cepMatchesUf("69301000", "RR"), true);
    assert.equal(cepMatchesUf("69301000", "AM"), false);
    assert.equal(cepMatchesUf("70040010", "DF"), true);
    assert.equal(cepMatchesUf("74000000", "GO"), true);
  });

  it("contrato do provedor não inclui o mínimo de rua; a regra interna do MasterPalm é separada", () => {
    assert.deepEqual(MASTERPALM_ADDRESS_MIN_LENGTH, { address: 3, district: 2, city: 2 });
    const b = meBody();
    b.to.address = "R";
    assert.deepEqual(validateMelhorEnvioCartRequest(b), { ok: true });
    assert.deepEqual(assessMasterPalmAddressQuality(b), { suspicious: ["to.address"] });
    assert.deepEqual(assessMasterPalmAddressQuality(meBody()), { suspicious: [] });
  });

  it("422 do provedor: gatilho automático não repete; retry idêntico bloqueado; após correção, um POST", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    await runPaid({ db, fetchImpl: makeFetch({ post: { status: 422, body: { errors: { "to.address": ["x"] } } } }) });
    assert.equal(exportDoc(db).status, SHIPPING_EXPORT_STATUS.FAILED);
    assert.deepEqual(exportDoc(db).lastErrorDetails.fieldPaths, ["to.address"]);
    const auto = makeFetch();
    await runPaid({ db, fetchImpl: auto });
    assert.equal(auto.calls.length, 0, "gatilho automático não repete");
    const outsider = makeFetch();
    await assert.rejects(
      handlers(db, { allowed: false, data: { lojaId: STORE_A, orderId: ORDER }, fetchImpl: outsider }).retryShippingExport(),
      (e) => e.code === "permission-denied",
    );
    assert.equal(outsider.calls.length, 0);
    const same = makeFetch();
    await assert.rejects(retryCallable(db, same), (e) => e.details?.code === "SHIPPING_RETRY_DATA_UNCHANGED");
    assert.equal(same.calls.length, 0);
    const cur = orderDoc(db);
    db.docs.set(`lojas/${STORE_A}/pre_pedidos/${ORDER}`, {
      ...cur, cliente: { ...cur.cliente, endereco: { ...cur.cliente.endereco, rua: "Avenida Rio Branco" } },
    });
    const admin = makeFetch();
    assert.equal((await retryCallable(db, admin)).status, SHIPPING_EXPORT_STATUS.EXPORTED);
    assert.equal(admin.posts().length, 1);
  });

  it("retry lê o endereço atual do pedido: rua corrigida (mesmo CEP) vai no novo POST", async () => {
    const shortStreet = order();
    shortStreet.cliente.endereco.rua = "R";
    const db = newDb({ ...storeDocs(), ...marker() });
    await runPaid({ db, fetchImpl: makeFetch({ post: { status: 422, body: {} } }), o: shortStreet });
    const fixed = orderDoc(db);
    db.docs.set(`lojas/${STORE_A}/pre_pedidos/${ORDER}`, {
      ...fixed, cliente: { ...fixed.cliente, endereco: { ...fixed.cliente.endereco, rua: "Av Rio Branco" } },
    });
    const fetchImpl = makeFetch();
    const res = await retryCallable(db, fetchImpl);
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
    const posts = fetchImpl.posts();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.to.address, "Av Rio Branco");
    assert.deepEqual(posts[0].body.volumes, [ME_PACKAGE], "pacote vem do recibo da cotação");
    assert.equal(posts[0].body.service, 4, "serviço vem do recibo da cotação");
    assert.equal(exportDoc(db).attempts, 2);
  });

  it("retry com CEP trocado no pedido falha pelo recibo, sem POST", async () => {
    const shortStreet = order();
    shortStreet.cliente.endereco.rua = "R";
    const db = newDb({ ...storeDocs(), ...marker() });
    await runPaid({ db, fetchImpl: makeFetch({ post: { status: 422, body: {} } }), o: shortStreet });
    const cur = orderDoc(db);
    db.docs.set(`lojas/${STORE_A}/pre_pedidos/${ORDER}`, {
      ...cur, cliente: { ...cur.cliente, endereco: { ...cur.cliente.endereco, rua: "Rua Nova", cep: "01001000" } },
    });
    const fetchImpl = makeFetch();
    const res = await retryCallable(db, fetchImpl);
    assert.equal(res.errorCode, SHIPPING_QUOTE_ERROR.DESTINATION_MISMATCH);
    assert.equal(fetchImpl.calls.length, 0);
  });
});

describe("Melhor Envio — identidade do remetente (PF/PJ)", () => {
  const CPF_REMETENTE = "52998224725";
  const SENDER_PF = { ...SENDER, name: "Ana Remetente", companyDocument: "", document: CPF_REMETENTE };
  const SENDER_BOTH = { ...SENDER, document: CPF_REMETENTE };

  it("regra determinística: só CPF → PF; só CNPJ → PJ; os dois → ambíguo; nenhum → ausente", () => {
    assert.equal(resolveSenderIdentity(SENDER_PF).type, SENDER_IDENTITY.PF);
    assert.equal(resolveSenderIdentity(SENDER).type, SENDER_IDENTITY.PJ);
    assert.equal(resolveSenderIdentity(SENDER_BOTH).type, SENDER_IDENTITY.AMBIGUOUS);
    assert.equal(resolveSenderIdentity({}).type, SENDER_IDENTITY.MISSING);
  });

  it("PF: envia só from.document (sem company_document)", () => {
    const body = meBody({ sender: SENDER_PF });
    assert.equal(body.from.document, CPF_REMETENTE);
    assert.equal("company_document" in body.from, false);
    assert.deepEqual(validateMelhorEnvioCartRequest(body), { ok: true });
  });

  it("PJ: envia só from.company_document (sem document)", () => {
    const body = meBody();
    assert.equal(body.from.company_document, "12345678000190");
    assert.equal("document" in body.from, false);
    assert.deepEqual(validateMelhorEnvioCartRequest(body), { ok: true });
  });

  it("PJ não comercial (declaração de conteúdo): non_commercial=true, sem invoice e sem IE inventada", () => {
    const body = meBody();
    assert.equal(body.options.non_commercial, true);
    assert.equal("invoice" in body.options, false);
    assert.equal("state_register" in body.from, false);
    assert.equal("economic_activity_code" in body.from, false);
    assert.equal(validateMelhorEnvioCartRequest(body).ok, true);
  });

  it("checagem recusa CPF e CNPJ juntos no mesmo lado", () => {
    const body = meBody();
    body.from.document = CPF_REMETENTE;
    const r = validateMelhorEnvioCartRequest(body);
    assert.equal(r.code, SHIPPING_EXPORT_ERROR.SENDER_DATA_REQUIRED);
    assert.deepEqual(r.fieldPaths, ["from.company_document", "from.document"]);
    const to = meBody();
    to.to.company_document = "12345678000190";
    assert.deepEqual(validateMelhorEnvioCartRequest(to).fieldPaths, ["to.company_document", "to.document"]);
  });

  it("cadastro com CPF e CNPJ: falha fechado antes do POST, sem escolher um, sem PII", async () => {
    const db = newDb({ ...storeDocs({ sender: SENDER_BOTH }), ...marker() });
    const fetchImpl = makeFetch();
    const res = await runPaid({ db, fetchImpl });
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.FAILED);
    assert.equal(res.lastErrorCode, SHIPPING_EXPORT_ERROR.SENDER_IDENTITY_AMBIGUOUS);
    assert.equal(fetchImpl.calls.length, 0, "nenhum POST");
    assert.deepEqual(exportDoc(db).lastErrorDetails, {
      source: "preflight", rule: "provider_contract", fieldPaths: ["from.company_document", "from.document"],
      errorCount: 2, errorClass: "provider_contract",
    });
    assertNoPii(exportDoc(db), "ledger");
    assert.ok(!JSON.stringify(exportDoc(db)).includes(CPF_REMETENTE));
    assert.ok(!JSON.stringify(orderDoc(db).shipping).includes(CPF_REMETENTE));
  });

  it("ambíguo continua bloqueado no retry autorizado (sem POST)", async () => {
    const db = newDb({ ...storeDocs({ sender: SENDER_BOTH }), ...marker() });
    await runPaid({ db, fetchImpl: makeFetch() });
    const fetchImpl = makeFetch();
    const res = await retryCallable(db, fetchImpl);
    assert.equal(res.errorCode, SHIPPING_EXPORT_ERROR.SENDER_IDENTITY_AMBIGUOUS);
    assert.equal(fetchImpl.calls.length, 0);
  });

  it("SuperFrete não é afetado pela regra de identidade do Melhor Envio", () => {
    const src = readFileSync(new URL("../src/shippingExport.js", import.meta.url), "utf8");
    const sf = src.slice(src.indexOf("export function buildSuperFreteCartRequest"), src.indexOf("/** Caminho de campo do provedor"));
    assert.match(sf, /document: so\.sender\.companyDocument \|\| so\.sender\.document/);
    assert.ok(!sf.includes("resolveSenderIdentity"));
  });
});

describe("Melhor Envio — tipo explícito do remetente (personType)", () => {
  const CPF_OK = "52998224725";
  const CNPJ_OK = "11222333000181";
  const SENDER_ONLY_CPF = { ...SENDER, name: "Ana Remetente", companyDocument: "", document: CPF_OK };
  const SENDER_ONLY_CNPJ = { ...SENDER, companyDocument: CNPJ_OK };
  const SENDER_BOTH_OK = { ...SENDER, companyDocument: CNPJ_OK, document: CPF_OK };
  const SECRETS = `lojas/${STORE_A}/config/fretes_secrets`;
  const save = (db, sender, flags) =>
    handlers(db, { data: { lojaId: STORE_A, sender, ...(flags ? { flags } : {}) } }).shippingSaveAutomationConfig();
  const getCfg = (db) => handlers(db, { data: { lojaId: STORE_A } }).shippingGetAutomationConfig();
  const captureLogs = async (fn) => {
    const lines = [];
    const orig = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = (...a) => lines.push(a.map(String).join(" "));
    try { await fn(); } finally { Object.assign(console, orig); }
    return lines.join("\n");
  };

  it("dígitos verificadores de CPF e CNPJ", () => {
    assert.equal(isValidCpfDigits(CPF_OK), true);
    assert.equal(isValidCpfDigits("52998224726"), false);
    assert.equal(isValidCpfDigits("11111111111"), false);
    assert.equal(isValidCnpj(CNPJ_OK), true);
    assert.equal(isValidCnpj("12345678000190"), false);
    assert.equal(isValidCnpj("00000000000000"), false);
  });

  it("cadastro antigo sem personType: só CPF → PF; só CNPJ → PJ; os dois → ambíguo; nenhum → ausente", () => {
    assert.deepEqual(resolveSenderIdentity(SENDER_ONLY_CPF), { type: SENDER_IDENTITY.PF, document: CPF_OK, source: "legacy" });
    assert.deepEqual(resolveSenderIdentity(SENDER_ONLY_CNPJ), { type: SENDER_IDENTITY.PJ, document: CNPJ_OK, source: "legacy" });
    assert.deepEqual(resolveSenderIdentity(SENDER_BOTH_OK), { type: SENDER_IDENTITY.AMBIGUOUS, source: "legacy" });
    assert.deepEqual(resolveSenderIdentity({ ...SENDER, companyDocument: "" }), { type: SENDER_IDENTITY.MISSING, source: "legacy" });
  });

  it("personType é a autoridade quando CPF e CNPJ coexistem; tipo inválido falha fechado", () => {
    assert.equal(resolveSenderIdentity({ ...SENDER_BOTH_OK, personType: "pf" }).type, SENDER_IDENTITY.PF);
    assert.equal(resolveSenderIdentity({ ...SENDER_BOTH_OK, personType: "pj" }).type, SENDER_IDENTITY.PJ);
    assert.equal(resolveSenderIdentity({ ...SENDER_ONLY_CNPJ, personType: "pf" }).type, SENDER_IDENTITY.MISSING);
    assert.equal(resolveSenderIdentity({ ...SENDER_BOTH_OK, personType: "PJ" }).type, SENDER_IDENTITY.MISSING);
    assert.equal(validateSenderReason({ ...SENDER_BOTH_OK, personType: "juridica" }), "person_type_invalid");
  });

  it("personType=pf com CPF e CNPJ guardados: payload envia só o CPF, sem IE", () => {
    const body = meBody({ sender: { ...SENDER_BOTH_OK, personType: SENDER_PERSON_TYPE.PF, stateRegister: "123456789" } });
    assert.equal(body.from.document, CPF_OK);
    assert.equal("company_document" in body.from, false);
    assert.equal("state_register" in body.from, false);
    assert.equal(body.options.non_commercial, true);
    assert.deepEqual(validateMelhorEnvioCartRequest(body), { ok: true });
  });

  it("personType=pj com CPF e CNPJ guardados: payload envia só o CNPJ", () => {
    const body = meBody({ sender: { ...SENDER_BOTH_OK, personType: SENDER_PERSON_TYPE.PJ } });
    assert.equal(body.from.company_document, CNPJ_OK);
    assert.equal("document" in body.from, false);
    assert.equal("state_register" in body.from, false);
    assert.deepEqual(validateMelhorEnvioCartRequest(body), { ok: true });
  });

  it("PJ com nota fiscal mantém a regra fiscal (IE + chave); PF com nota fiscal não envia IE e não chega ao POST", () => {
    const nf = order("melhor_envio", { notaFiscal: { chave: "1".repeat(44) } });
    const pj = meBody({ o: nf, sender: { ...SENDER_BOTH_OK, personType: "pj", shippingDocument: "nota_fiscal", stateRegister: "123456789" } });
    assert.equal(pj.from.state_register, "123456789");
    assert.equal(pj.options.non_commercial, false);
    assert.deepEqual(validateMelhorEnvioCartRequest(pj), { ok: true });
    const pf = meBody({ o: nf, sender: { ...SENDER_BOTH_OK, personType: "pf", shippingDocument: "nota_fiscal", stateRegister: "123456789" } });
    assert.equal("state_register" in pf.from, false);
    assert.equal(validateMelhorEnvioCartRequest(pf).ok, false);
  });

  it("salvar PF sem CPF (ou com CPF inválido) é recusado, sem gravar", async () => {
    const db = newDb({ [SECRETS]: { sender: SENDER_ONLY_CNPJ } });
    await assert.rejects(save(db, { ...SENDER_ONLY_CNPJ, personType: "pf" }),
      (e) => e.code === "invalid-argument" && e.details?.code === SHIPPING_EXPORT_ERROR.SENDER_CPF_REQUIRED);
    await assert.rejects(save(db, { ...SENDER_ONLY_CNPJ, document: "52998224726", personType: "pf" }),
      (e) => e.details?.code === SHIPPING_EXPORT_ERROR.SENDER_CPF_REQUIRED);
    assert.equal(db.writes.length, 0);
  });

  it("salvar PJ sem CNPJ (ou com CNPJ inválido) é recusado, sem gravar", async () => {
    const db = newDb({ [SECRETS]: { sender: SENDER_ONLY_CPF } });
    await assert.rejects(save(db, { ...SENDER_ONLY_CPF, personType: "pj" }),
      (e) => e.code === "invalid-argument" && e.details?.code === SHIPPING_EXPORT_ERROR.SENDER_CNPJ_REQUIRED);
    await assert.rejects(save(db, { ...SENDER_ONLY_CPF, companyDocument: "12345678000190", personType: "pj" }),
      (e) => e.details?.code === SHIPPING_EXPORT_ERROR.SENDER_CNPJ_REQUIRED);
    assert.equal(db.writes.length, 0);
  });

  it("personType fora de pf/pj é recusado, sem gravar", async () => {
    const db = newDb({ [SECRETS]: { sender: SENDER_BOTH_OK } });
    for (const bad of ["PF", "pessoa_fisica", "", " pf", null, 1, true, {}]) {
      await assert.rejects(save(db, { ...SENDER_BOTH_OK, personType: bad }),
        (e) => e.code === "invalid-argument" && e.details?.code === SHIPPING_EXPORT_ERROR.SENDER_PERSON_TYPE_INVALID,
        `aceitou ${JSON.stringify(bad)}`);
    }
    assert.equal(db.writes.length, 0);
  });

  it("salvar e recarregar mantém personType; documentos antigos ficam guardados, só mascarados na leitura", async () => {
    const db = newDb({ [SECRETS]: { sender: SENDER_BOTH_OK } });
    const before = await getCfg(db);
    assert.equal(before.sender.personType, null);
    assert.equal(before.senderIdentity, SENDER_IDENTITY.AMBIGUOUS);
    assert.equal(before.senderComplete, false);

    await save(db, { ...SENDER_BOTH_OK, document: "••••4725", companyDocument: "••••0181", personType: "pj" });
    const stored = db.docs.get(SECRETS).sender;
    assert.equal(stored.personType, "pj");
    assert.equal(stored.document, CPF_OK, "CPF antigo não é apagado");
    assert.equal(stored.companyDocument, CNPJ_OK);

    const after = await getCfg(db);
    assert.equal(after.sender.personType, "pj");
    assert.equal(after.senderIdentity, SENDER_IDENTITY.PJ);
    assert.equal(after.senderComplete, true);
    assert.ok(!JSON.stringify(after).includes(CPF_OK));
    assert.ok(!JSON.stringify(after).includes(CNPJ_OK));
  });

  it("salvamentos sem personType (flags, remetente de app antigo, token do Melhor Envio) não apagam o tipo", async () => {
    const db = newDb({ [SECRETS]: { sender: { ...SENDER_BOTH_OK, personType: "pf" } } });
    await handlers(db, { data: { lojaId: STORE_A, flags: { melhorEnvio: false } } }).shippingSaveAutomationConfig();
    await save(db, { ...SENDER_BOTH_OK, city: "Campinas" });
    const meFetch = async () => response(200, { firstname: "Loja" });
    await createMelhorEnvioHandlers({
      db,
      collectionLojas: "lojas",
      canManageStoreConfigServerSide: async () => true,
      checkRateLimit: async () => {},
      getCallableIdentifier: () => "uid-1",
      fetchWithTimeout: meFetch,
      request: { auth: { uid: "uid-1", token: {} }, data: { lojaId: STORE_A, token: TOKEN_A, cepOrigem: "01310100", sandbox: false } },
    }).melhorEnvioSaveConfig();
    const stored = db.docs.get(SECRETS);
    assert.equal(stored.sender.personType, "pf");
    assert.equal(stored.sender.city, "Campinas");
    assert.equal(stored.melhor_envio.token, TOKEN_A);
    assert.equal((await getCfg(db)).senderIdentity, SENDER_IDENTITY.PF);
  });

  it("só o callable de automação grava fretes_secrets.sender (publicação e integrações não tocam no remetente)", () => {
    const srcDir = new URL("../src/", import.meta.url);
    const files = ["../index.js", ...["melhorEnvioIntegration.js", "superFreteIntegration.js", "shippingPreOrder.js",
      "storeQuotePublication.js"].map((f) => `../src/${f}`)];
    for (const f of files) {
      const src = readFileSync(new URL(f, srcDir), "utf8");
      assert.ok(!/\bsender\b/.test(src), `${f} referencia sender`);
    }
  });

  it("retry usa o personType salvo: ambíguo falha sem POST; depois de escolher PJ, envia só o CNPJ", async () => {
    const db = newDb({ ...storeDocs({ sender: SENDER_BOTH_OK }), ...marker() });
    const first = await runPaid({ db, fetchImpl: makeFetch() });
    assert.equal(first.lastErrorCode, SHIPPING_EXPORT_ERROR.SENDER_IDENTITY_AMBIGUOUS);

    const fetchImpl = makeFetch();
    const logs = await captureLogs(async () => {
      await save(db, { personType: "pj" });
      const res = await retryCallable(db, fetchImpl);
      assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
    });
    assert.equal(fetchImpl.posts().length, 1);
    const from = fetchImpl.posts()[0].body.from;
    assert.equal(from.company_document, CNPJ_OK);
    assert.equal("document" in from, false);
    assert.equal(exportDoc(db).attempts, 2);
    for (const forbidden of [CPF_OK, CNPJ_OK, TOKEN_A, "Loja A Ltda", "Rua da Loja"]) {
      assert.ok(!logs.includes(forbidden), `log contém ${forbidden}`);
    }
    assertNoPii(exportDoc(db), "ledger");
    assert.ok(!JSON.stringify(exportDoc(db)).includes(CNPJ_OK));
  });

  it("personType=pf: exportação envia só o CPF, sem PII em log nem no ledger", async () => {
    const db = newDb({ ...storeDocs({ sender: { ...SENDER_BOTH_OK, personType: "pf" } }), ...marker() });
    const fetchImpl = makeFetch();
    const logs = await captureLogs(() => runPaid({ db, fetchImpl }));
    assert.equal(exportDoc(db).status, SHIPPING_EXPORT_STATUS.EXPORTED);
    const from = fetchImpl.posts()[0].body.from;
    assert.equal(from.document, CPF_OK);
    assert.equal("company_document" in from, false);
    for (const forbidden of [CPF_OK, CNPJ_OK, TOKEN_A]) assert.ok(!logs.includes(forbidden), `log contém ${forbidden}`);
    assert.ok(!JSON.stringify(exportDoc(db)).includes(CPF_OK));
  });
});

describe("CNPJ numérico e alfanumérico (Receita Federal)", () => {
  const CPF_OK = "52998224725";
  const CNPJ_NUM = "11222333000181";
  const CNPJ_ALFA = "12ABC34501DE35";
  const SECRETS = `lojas/${STORE_A}/config/fretes_secrets`;
  const SENDER_ALFA = { ...SENDER, companyDocument: CNPJ_ALFA };
  const save = (db, sender) =>
    handlers(db, { data: { lojaId: STORE_A, sender } }).shippingSaveAutomationConfig();

  it("valida CNPJ numérico antigo e alfanumérico pelo mesmo algoritmo de DV", () => {
    assert.equal(isValidCnpj(CNPJ_NUM), true);
    assert.equal(isValidCnpj("11222333000182"), false);
    assert.equal(isValidCnpj(CNPJ_ALFA), true, "exemplo oficial 12.ABC.345/01DE-35");
    assert.equal(isValidCnpj("12ABC34501DE36"), false, "DV alfanumérico errado");
    assert.equal(isValidCnpj("12ABC34501DF35"), false);
  });

  it("normaliza: maiúsculas, sem pontuação, letras preservadas, sempre string", () => {
    assert.equal(normalizeCnpj("12.abc.345/01de-35"), CNPJ_ALFA);
    assert.equal(normalizeCnpj(" 11.222.333/0001-81 "), CNPJ_NUM);
    assert.equal(isValidCnpj("12.abc.345/01de-35"), true);
    assert.match(normalizeCnpj("12abc34501de35"), /ABC/);
    assert.equal(typeof normalizeCnpj(11222333000181), "string");
  });

  it("exige 14 posições e as duas últimas numéricas", () => {
    assert.equal(isValidCnpj("12ABC34501DE3"), false);
    assert.equal(isValidCnpj("12ABC34501DE355"), false);
    assert.equal(isCnpjShape("12ABC34501DEA5"), false);
    assert.equal(isValidCnpj("12ABC34501DEA5"), false);
    assert.equal(isCnpjShape(CNPJ_ALFA), true);
    assert.equal(isCnpjShape(Number(CNPJ_NUM)), false, "nunca número");
  });

  it("salvar PJ com CNPJ numérico válido é aceito e guardado como string", async () => {
    const db = newDb();
    await save(db, { ...SENDER, companyDocument: "11.222.333/0001-81", personType: "pj" });
    const stored = db.docs.get(SECRETS).sender;
    assert.equal(stored.companyDocument, CNPJ_NUM);
    assert.equal(typeof stored.companyDocument, "string");
  });

  it("salvar PJ com CNPJ alfanumérico válido (minúsculo e formatado) guarda a forma canônica", async () => {
    const db = newDb();
    await save(db, { ...SENDER, companyDocument: "12.abc.345/01de-35", personType: "pj" });
    const stored = db.docs.get(SECRETS).sender;
    assert.equal(stored.companyDocument, CNPJ_ALFA);
    assert.equal(stored.personType, "pj");
    const cfg = await handlers(db, { data: { lojaId: STORE_A } }).shippingGetAutomationConfig();
    assert.equal(cfg.sender.companyDocumentMasked, "••••DE35");
    assert.equal(cfg.senderIdentity, SENDER_IDENTITY.PJ);
    assert.ok(!JSON.stringify(cfg).includes(CNPJ_ALFA));
  });

  it("salvar PJ com CNPJ inválido (DV, tamanho ou DV com letra) é recusado, sem gravar", async () => {
    const db = newDb();
    for (const bad of ["12ABC34501DE36", "12ABC34501DE3", "12ABC34501DEA5", "11222333000182"]) {
      await assert.rejects(save(db, { ...SENDER, companyDocument: bad, personType: "pj" }),
        (e) => e.code === "invalid-argument" && e.details?.code === SHIPPING_EXPORT_ERROR.SENDER_CNPJ_REQUIRED, bad);
    }
    assert.equal(db.writes.length, 0);
  });

  it("cadastro antigo só com CNPJ alfanumérico resolve PJ; com CPF junto continua ambíguo", () => {
    assert.deepEqual(resolveSenderIdentity(SENDER_ALFA), { type: SENDER_IDENTITY.PJ, document: CNPJ_ALFA, source: "legacy" });
    assert.equal(resolveSenderIdentity({ ...SENDER_ALFA, document: CPF_OK }).type, SENDER_IDENTITY.AMBIGUOUS);
  });

  it("payload PJ alfanumérico: só from.company_document canônico; checagem não exige só dígitos", () => {
    const body = meBody({ sender: { ...SENDER_ALFA, document: CPF_OK, personType: "pj" } });
    assert.equal(body.from.company_document, CNPJ_ALFA);
    assert.equal(typeof body.from.company_document, "string");
    assert.equal("document" in body.from, false);
    assert.deepEqual(validateMelhorEnvioCartRequest(body), { ok: true });
  });

  it("payload PF com CNPJ alfanumérico guardado: só from.document", () => {
    const body = meBody({ sender: { ...SENDER_ALFA, document: CPF_OK, personType: "pf" } });
    assert.equal(body.from.document, CPF_OK);
    assert.equal("company_document" in body.from, false);
    assert.deepEqual(validateMelhorEnvioCartRequest(body), { ok: true });
  });

  it("checagem recusa company_document fora da forma canônica (formatado ou minúsculo)", () => {
    for (const raw of ["12.ABC.345/01DE-35", "12abc34501de35", "12ABC34501DEA5"]) {
      const body = meBody({ sender: SENDER_ALFA });
      body.from.company_document = raw;
      assert.deepEqual(validateMelhorEnvioCartRequest(body).fieldPaths, ["from.company_document"], raw);
    }
  });

  it("destinatário com CNPJ alfanumérico vai em to.company_document; CPF continua em to.document", () => {
    const pj = meBody({ o: order("melhor_envio", { cliente: { ...order().cliente, cpf: "12.abc.345/01de-35" } }) });
    assert.equal(pj.to.company_document, CNPJ_ALFA);
    assert.equal("document" in pj.to, false);
    assert.deepEqual(validateMelhorEnvioCartRequest(pj), { ok: true });
    const pf = meBody();
    assert.equal(pf.to.document, "98765432100");
    assert.equal("company_document" in pf.to, false);
  });

  it("exportação PJ alfanumérica envia o CNPJ canônico, sem CPF/CNPJ em log nem no ledger", async () => {
    const db = newDb({ ...storeDocs({ sender: { ...SENDER_ALFA, document: CPF_OK, personType: "pj" } }), ...marker() });
    const fetchImpl = makeFetch();
    const lines = [];
    const orig = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = (...a) => lines.push(a.map(String).join(" "));
    try { await runPaid({ db, fetchImpl }); } finally { Object.assign(console, orig); }
    assert.equal(exportDoc(db).status, SHIPPING_EXPORT_STATUS.EXPORTED);
    const from = fetchImpl.posts()[0].body.from;
    assert.equal(from.company_document, CNPJ_ALFA);
    assert.equal("document" in from, false);
    const out = lines.join("\n");
    for (const forbidden of [CPF_OK, CNPJ_ALFA, TOKEN_A]) assert.ok(!out.includes(forbidden), `log contém ${forbidden}`);
    assert.ok(!JSON.stringify(exportDoc(db)).includes(CNPJ_ALFA));
  });
});

// ---------------------------------------------------------------------------
// Endereço de entrega: regra interna bloqueante, fingerprint e correção pelo lojista
// ---------------------------------------------------------------------------

const ORDER_PATH = `lojas/${STORE_A}/pre_pedidos/${ORDER}`;
const withStreet = (o, rua) => ({ ...o, cliente: { ...o.cliente, endereco: { ...o.cliente.endereco, rua } } });
const ME_422_ADDRESS = { status: 422, body: { errors: { "to.address": ["O endereço Av Rio Branco é inválido"] } } };

function shippingOrderFor(o, sender = SENDER) {
  const quote = {
    provider: "melhor_envio", shippingQuoteId: QUOTE_ID, serviceId: "4", serviceName: "SEDEX",
    carrierName: "Correios", quotedPrice: 15, chargedPrice: 15, deadlineDays: 3,
    insuranceValue: 150, providerPackage: ME_PACKAGE,
  };
  const built = buildShippingOrder({ order: o, storeId: STORE_A, orderId: ORDER, provider: "melhor_envio", sender, quote });
  assert.equal(built.ok, true);
  return built.shippingOrder;
}

async function seed422(o = order(), post = ME_422_ADDRESS) {
  const db = newDb({ ...storeDocs({ flag: false }), ...marker() });
  db.docs.set(`lojas/${STORE_A}/config/fretes_secrets`, {
    ...db.docs.get(`lojas/${STORE_A}/config/fretes_secrets`),
    automation: { shippingAutoExportMelhorEnvio: true },
  });
  await runPaid({ db, o, fetchImpl: makeFetch({ post }) });
  const s = db.docs.get(`lojas/${STORE_A}/config/fretes_secrets`);
  db.docs.set(`lojas/${STORE_A}/config/fretes_secrets`, { ...s, automation: { shippingAutoExportMelhorEnvio: false } });
  assert.equal(exportDoc(db).status, SHIPPING_EXPORT_STATUS.FAILED);
  assert.equal(exportDoc(db).lastErrorCode, SHIPPING_EXPORT_ERROR.PROVIDER_VALIDATION_FAILED);
  return db;
}

const editCallable = (db, address, { allowed = true, lojaId = STORE_A, canManage = null, uid = "uid-1" } = {}) =>
  createShippingExportHandlers({
    db,
    collectionLojas: "lojas",
    canManageStoreConfigServerSide: canManage ?? (async () => allowed),
    checkRateLimit: async () => {},
    getCallableIdentifier: () => uid,
    fetchWithTimeout: makeFetch(),
    request: { auth: { uid, token: {} }, data: { lojaId, orderId: ORDER, address } },
    cutoverMs: CUTOVER_MS,
  }).updatePrePedidoDeliveryAddress();

const VALID_EDIT = {
  street: "Avenida Rio Branco",
  number: "100",
  complement: "ap 3",
  district: "Centro",
  city: "Rio de Janeiro",
  state: "RJ",
  postalCode: "20040-020",
};

const auditDocs = (db) => [...db.docs.entries()]
  .filter(([k]) => k.startsWith(`lojas/${STORE_A}/${SHIPPING_AUDIT_COL}/`))
  .map(([, v]) => v);

describe("regra interna de endereço (MasterPalm) — bloqueante", () => {
  it("conta só letras e dígitos, depois do trim", () => {
    assert.equal(meaningfulLength("  R  "), 1);
    assert.equal(meaningfulLength("R."), 1);
    assert.equal(meaningfulLength("R. A"), 2);
    assert.equal(meaningfulLength("Rua"), 3);
    assert.equal(meaningfulLength("São"), 3);
    assert.equal(meaningfulLength(" - . "), 0);
  });

  it("classificada como regra interna, não como exigência do provedor", () => {
    assert.equal(MASTERPALM_ADDRESS_RULE, "masterpalm_internal_quality");
    const r = validateRecipientAddressQuality({ address: "R", district: "C", city: "X" });
    assert.equal(r.code, SHIPPING_EXPORT_ERROR.RECIPIENT_ADDRESS_INVALID);
    assert.equal(r.rule, MASTERPALM_ADDRESS_RULE);
    assert.deepEqual(r.fieldPaths, ["to.address", "to.city", "to.district"]);
    assert.deepEqual(validateRecipientAddressQuality({ address: "Rua", district: "Vl", city: "Rio" }), { ok: true });
    assert.deepEqual(validateRecipientAddressQuality({ address: "R.", district: "Centro", city: "Rio" }).fieldPaths, ["to.address"]);
  });

  it("gatilho automático, rua com 1 caractere → RECIPIENT_ADDRESS_INVALID, nenhum POST", async () => {
    const db = newDb({ ...storeDocs(), ...marker() });
    const fetchImpl = makeFetch();
    const res = await runPaid({ db, fetchImpl, o: withStreet(order(), "R") });
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.FAILED);
    assert.equal(res.lastErrorCode, SHIPPING_EXPORT_ERROR.RECIPIENT_ADDRESS_INVALID);
    assert.equal(fetchImpl.calls.length, 0);
    const exp = exportDoc(db);
    assert.equal(exp.status, SHIPPING_EXPORT_STATUS.FAILED);
    assert.equal(exp.addressCorrectionRequired, true);
    assert.deepEqual(exp.lastErrorDetails, {
      source: "preflight", rule: MASTERPALM_ADDRESS_RULE, fieldPaths: ["to.address"],
      errorCount: 1, errorClass: MASTERPALM_ADDRESS_RULE,
    });
    assert.equal(orderDoc(db).shipping.export.addressCorrectionRequired, true);
    assert.equal(orderDoc(db).shipping.export.lastErrorCode, SHIPPING_EXPORT_ERROR.RECIPIENT_ADDRESS_INVALID);
  });

  it("rua com 2 caracteres e bairro/cidade curtos também bloqueiam, sem POST", async () => {
    for (const [field, value, path] of [["rua", "Ru", "to.address"], ["bairro", "C", "to.district"], ["cidade", "R", "to.city"]]) {
      const db = newDb({ ...storeDocs(), ...marker() });
      const o = order();
      const fetchImpl = makeFetch();
      await runPaid({ db, fetchImpl, o: { ...o, cliente: { ...o.cliente, endereco: { ...o.cliente.endereco, [field]: value } } } });
      assert.equal(fetchImpl.calls.length, 0, field);
      assert.deepEqual(exportDoc(db).lastErrorDetails.fieldPaths, [path], field);
    }
  });

  it("caso Nathy: falha 422 antiga (sem fingerprint), rua com 1 caractere → retry vira RECIPIENT_ADDRESS_INVALID, sem POST", async () => {
    const db = newDb({ ...storeDocs({ flag: false }), ...marker() });
    db.docs.set(ORDER_PATH, { ...paidAfter(withStreet(order(), "R")), status: "confirmado" });
    db.docs.set(`lojas/${STORE_A}/shipping_preorders/${shippingExportDocId("melhor_envio", ORDER)}`, {
      status: SHIPPING_EXPORT_STATUS.FAILED,
      attempts: 7,
      providerShipmentId: null,
      lastErrorCode: SHIPPING_EXPORT_ERROR.PROVIDER_VALIDATION_FAILED,
      lastErrorDetails: { source: "provider", httpStatus: 422, fieldPaths: ["to.address"], errorCount: 1, errorClass: "field_validation" },
    });
    const fetchImpl = makeFetch();
    const res = await retryCallable(db, fetchImpl);
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, SHIPPING_EXPORT_ERROR.RECIPIENT_ADDRESS_INVALID);
    assert.equal(res.addressCorrectionRequired, true);
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(exportDoc(db).status, SHIPPING_EXPORT_STATUS.FAILED);
    assert.equal(exportDoc(db).providerShipmentId, null);
    const again = makeFetch();
    for (let i = 0; i < 3; i++) await retryCallable(db, again);
    assert.equal(again.calls.length, 0, "toques repetidos com endereço inválido nunca chegam ao provedor");
  });

  it("falha 422 antiga (sem fingerprint) com endereço atual válido → retry segue os gates normais, um POST", async () => {
    const db = newDb({ ...storeDocs({ flag: false }), ...marker() });
    db.docs.set(ORDER_PATH, { ...paidAfter(order()), status: "confirmado" });
    db.docs.set(`lojas/${STORE_A}/shipping_preorders/${shippingExportDocId("melhor_envio", ORDER)}`, {
      status: SHIPPING_EXPORT_STATUS.FAILED,
      attempts: 7,
      providerShipmentId: null,
      lastErrorCode: SHIPPING_EXPORT_ERROR.PROVIDER_VALIDATION_FAILED,
      lastErrorDetails: { source: "provider", httpStatus: 422, fieldPaths: ["to.address"], errorCount: 1, errorClass: "field_validation" },
    });
    const outsider = makeFetch();
    await assert.rejects(
      handlers(db, { allowed: false, data: { lojaId: STORE_A, orderId: ORDER }, fetchImpl: outsider }).retryShippingExport(),
      (e) => e.code === "permission-denied",
    );
    assert.equal(outsider.calls.length, 0);
    const fetchImpl = makeFetch();
    const res = await retryCallable(db, fetchImpl);
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
    assert.equal(fetchImpl.posts().length, 1);
    assert.equal(exportDoc(db).attempts, 8);
  });
});

describe("fingerprint do payload e bloqueio de retry idêntico", () => {
  it("determinístico; muda com endereço, remetente e modo fiscal", () => {
    const base = shippingOrderFor(order());
    const fp = shippingPayloadFingerprint("melhor_envio", base);
    assert.match(fp, /^[0-9a-f]{64}$/);
    assert.equal(shippingPayloadFingerprint("melhor_envio", shippingOrderFor(order())), fp);
    assert.notEqual(shippingPayloadFingerprint("melhor_envio", shippingOrderFor(withStreet(order(), "Avenida Rio Branco"))), fp);
    const o2 = order();
    assert.notEqual(shippingPayloadFingerprint("melhor_envio", shippingOrderFor({
      ...o2, cliente: { ...o2.cliente, endereco: { ...o2.cliente.endereco, numero: "101" } },
    })), fp);
    assert.notEqual(shippingPayloadFingerprint("melhor_envio", shippingOrderFor(order(), { ...SENDER, number: "51" })), fp);
    assert.notEqual(shippingPayloadFingerprint("melhor_envio", shippingOrderFor(order(), {
      ...SENDER, companyDocument: "", document: "52998224725", personType: "pf",
    })), fp);
    const nf = shippingOrderFor({ ...order(), notaFiscal: { chave: "1".repeat(44) } }, {
      ...SENDER, shippingDocument: "nota_fiscal", stateRegister: "123456789",
    });
    assert.notEqual(shippingPayloadFingerprint("melhor_envio", nf), fp);
    assert.notEqual(shippingPayloadFingerprint("melhor_envio", { ...base, serviceId: "3" }), fp);
    assert.notEqual(shippingPayloadFingerprint("melhor_envio", { ...base, package: { ...base.package, weight: 1 } }), fp);
    assert.notEqual(shippingPayloadFingerprint("melhor_envio", { ...base, items: [{ ...base.items[0], quantity: 9 }] }), fp);
    assert.equal(shippingPayloadFingerprint("melhor_envio", null), null);
  });

  it("não expõe PII: só o hash fica no ledger; nada no espelho do pedido nem nos logs", async () => {
    const lines = [];
    const orig = console.log;
    console.log = (...a) => lines.push(a.join(" "));
    let db;
    try { db = await seed422(); } finally { console.log = orig; }
    const fp = exportDoc(db).lastPayloadFingerprint;
    assert.match(fp, /^[0-9a-f]{64}$/);
    for (const forbidden of [...PII, "Av Rio Branco", "Rio de Janeiro"]) assert.ok(!fp.includes(forbidden));
    assert.equal("lastPayloadFingerprint" in orderDoc(db).shipping.export, false);
    const out = lines.join("\n");
    assert.ok(!out.includes(fp), "fingerprint não vai para log");
    for (const forbidden of [...PII, TOKEN_A]) assert.ok(!out.includes(forbidden), `log contém ${forbidden}`);
  });

  it("422 + fingerprint igual → SHIPPING_RETRY_DATA_UNCHANGED, nenhum POST, ledger intacto", async () => {
    const db = await seed422();
    const before = exportDoc(db);
    const fetchImpl = makeFetch();
    await assert.rejects(retryCallable(db, fetchImpl), (e) => e.code === "failed-precondition"
      && e.details?.code === "SHIPPING_RETRY_DATA_UNCHANGED"
      && e.details?.addressCorrectionRequired === true
      && e.message === "Os dados rejeitados pelo Melhor Envio ainda não foram alterados. Corrija o endereço antes de tentar novamente.");
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(exportDoc(db), before, "ledger não foi regravado");
  });

  it("toques sequenciais com payload idêntico após a falha → nenhum novo POST", async () => {
    const db = await seed422();
    const fetchImpl = makeFetch();
    for (let i = 0; i < 6; i++) {
      await assert.rejects(retryCallable(db, fetchImpl), (e) => e.details?.code === "SHIPPING_RETRY_DATA_UNCHANGED");
    }
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(exportDoc(db).attempts, 1);
  });

  it("422 + rua corrigida + mesmo CEP → elegível, exatamente um POST com a rua nova", async () => {
    const db = await seed422();
    await editCallable(db, VALID_EDIT);
    assert.equal(orderDoc(db).shipping.export.addressCorrectionRequired, false);
    const fetchImpl = makeFetch();
    const res = await retryCallable(db, fetchImpl);
    assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
    assert.equal(fetchImpl.posts().length, 1);
    assert.equal(fetchImpl.posts()[0].body.to.address, "Avenida Rio Branco");
    assert.equal(exportDoc(db).attempts, 2);
    assert.equal(exportDoc(db).addressCorrectionRequired, false);
  });

  it("corrigido mas recusado de novo → novo fingerprint guardado e o próximo retry idêntico é bloqueado", async () => {
    const db = await seed422();
    const first = exportDoc(db).lastPayloadFingerprint;
    await editCallable(db, VALID_EDIT);
    const rejected = makeFetch({ post: ME_422_ADDRESS });
    assert.equal((await retryCallable(db, rejected)).status, SHIPPING_EXPORT_STATUS.FAILED);
    assert.equal(rejected.posts().length, 1);
    assert.notEqual(exportDoc(db).lastPayloadFingerprint, first);
    const again = makeFetch();
    await assert.rejects(retryCallable(db, again), (e) => e.details?.code === "SHIPPING_RETRY_DATA_UNCHANGED");
    assert.equal(again.calls.length, 0);
  });

  it("422 + CEP alterado → SHIPPING_QUOTE_DESTINATION_MISMATCH, nenhum POST, recibo intocado", async () => {
    const db = await seed422();
    const receiptPath = `lojas/${STORE_A}/shipping_quotes/${RECEIPT}`;
    const receiptBefore = structuredClone(db.docs.get(receiptPath));
    const edit = await editCallable(db, { ...VALID_EDIT, postalCode: "22041-001" });
    assert.equal(edit.quoteValid, false);
    assert.equal(edit.quoteErrorCode, SHIPPING_QUOTE_ERROR.DESTINATION_MISMATCH);
    const fetchImpl = makeFetch();
    const res = await retryCallable(db, fetchImpl);
    assert.equal(res.errorCode, SHIPPING_QUOTE_ERROR.DESTINATION_MISMATCH);
    assert.equal(fetchImpl.calls.length, 0);
    assert.deepEqual(db.docs.get(receiptPath), receiptBefore);
  });

  it("duplo clique após correção: só um POST (lease da reserva)", async () => {
    const db = await seed422();
    await editCallable(db, VALID_EDIT);
    const fetchImpl = makeFetch();
    const results = await Promise.allSettled([retryCallable(db, fetchImpl), retryCallable(db, fetchImpl)]);
    assert.equal(fetchImpl.posts().length, 1);
    assert.ok(results.some((r) => r.status === "fulfilled" && r.value.status === SHIPPING_EXPORT_STATUS.EXPORTED));
    assert.equal(exportDoc(db).attempts, 2);
  });

  it("fingerprint ignora dados fora da requisição ao provedor (notas, status de UI, carimbos, e-mail)", () => {
    const base = shippingOrderFor(order());
    const fp = shippingPayloadFingerprint("melhor_envio", base);
    const noisy = order("melhor_envio", {
      observacoes: "ligar antes de entregar",
      notaInterna: "cliente antiga",
      updatedAt: "2026-11-01T10:00:00Z",
      ui: { expandido: true, abaAtiva: "envio" },
      statusPublico: "em_separacao",
      pagamento: "cartao",
    });
    noisy.cliente = { ...noisy.cliente, email: "outra@example.com" };
    assert.equal(shippingPayloadFingerprint("melhor_envio", shippingOrderFor(noisy)), fp);
  });

  it("422 em to.address + só metadados alterados no pedido → fingerprint igual, retry continua bloqueado", async () => {
    const db = await seed422();
    const fp = exportDoc(db).lastPayloadFingerprint;
    const cur = orderDoc(db);
    db.docs.set(ORDER_PATH, {
      ...cur,
      observacoes: "ligar antes de entregar",
      notaInterna: "cliente antiga",
      updatedAt: "2026-11-01T10:00:00Z",
      ui: { expandido: true },
      cliente: { ...cur.cliente, email: "outra@example.com" },
    });
    const fetchImpl = makeFetch();
    await assert.rejects(retryCallable(db, fetchImpl), (e) => e.details?.code === "SHIPPING_RETRY_DATA_UNCHANGED");
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(exportDoc(db).lastPayloadFingerprint, fp);
  });

  it("422 em campo específico fora do endereço + payload igual → bloqueado sem pedir correção de endereço", async () => {
    const db = await seed422(order(), { status: 422, body: { errors: { "products.0.name": ["inválido"] } } });
    assert.equal(exportDoc(db).addressCorrectionRequired, false);
    const fetchImpl = makeFetch();
    await assert.rejects(retryCallable(db, fetchImpl), (e) => e.details?.code === "SHIPPING_RETRY_DATA_UNCHANGED"
      && e.details?.addressCorrectionRequired === false
      && e.message === SHIPPING_RETRY_FIELDS_UNCHANGED_MESSAGE);
    assert.equal(fetchImpl.calls.length, 0);
  });

  it("só caminhos do payload contam como campo específico", () => {
    assert.equal(hasSpecificProviderFieldPaths(["to.address"]), true);
    assert.equal(hasSpecificProviderFieldPaths(["products.0.name"]), true);
    assert.equal(hasSpecificProviderFieldPaths(["from.company_document"]), true);
    assert.equal(hasSpecificProviderFieldPaths([]), false);
    assert.equal(hasSpecificProviderFieldPaths(undefined), false);
    assert.equal(hasSpecificProviderFieldPaths(["message"]), false);
    assert.equal(hasSpecificProviderFieldPaths(["error", "detail"]), false);
  });

  it("falha 422 só por campo do destino ligado a endereço pede correção de endereço", () => {
    assert.equal(requiresAddressCorrection("PROVIDER_VALIDATION_FAILED", ["to.address"]), true);
    assert.equal(requiresAddressCorrection("PROVIDER_VALIDATION_FAILED", ["to.document"]), false);
    assert.equal(requiresAddressCorrection("PROVIDER_VALIDATION_FAILED", []), false);
    assert.equal(requiresAddressCorrection("RECIPIENT_ADDRESS_INVALID", undefined), true);
    assert.equal(requiresAddressCorrection("PROVIDER_AUTH_FAILED", ["to.address"]), false);
  });
});

describe("422 genérico: sem exigir mudança de dado, só retry explícito do lojista", () => {
  const GENERIC_BODIES = [{ message: "Erro ao processar" }, { error: { message: "Erro" } }, "<html>erro</html>"];

  it("payload igual não é bloqueado pela regra de dado inalterado; retry explícito faz um POST", async () => {
    for (const body of GENERIC_BODIES) {
      const db = await seed422(order(), { status: 422, body });
      assert.equal(hasSpecificProviderFieldPaths(exportDoc(db).lastErrorDetails.fieldPaths), false);
      assert.equal(exportDoc(db).addressCorrectionRequired, false);
      const fp = exportDoc(db).lastPayloadFingerprint;
      assert.match(fp, /^[0-9a-f]{64}$/);
      const fetchImpl = makeFetch();
      const res = await retryCallable(db, fetchImpl);
      assert.equal(res.status, SHIPPING_EXPORT_STATUS.EXPORTED);
      assert.equal(fetchImpl.posts().length, 1);
      assert.equal(fetchImpl.posts()[0].body.to.address, "Av Rio Branco", "mesmo payload, sem mudança forçada");
    }
  });

  it("nunca há retry automático: novo gatilho de pagamento não chama o provedor", async () => {
    const db = await seed422(order(), { status: 422, body: { message: "Erro" } });
    const s = db.docs.get(`lojas/${STORE_A}/config/fretes_secrets`);
    db.docs.set(`lojas/${STORE_A}/config/fretes_secrets`, { ...s, automation: { shippingAutoExportMelhorEnvio: true } });
    const auto = makeFetch();
    const res = await runPaid({ db, fetchImpl: auto });
    assert.equal(res.reason, "already_attempted");
    assert.equal(auto.calls.length, 0);
    assert.equal(exportDoc(db).attempts, 1);
  });

  it("retry genérico passa pelo rate limit; limite estourado → nenhum POST", async () => {
    const db = await seed422(order(), { status: 422, body: { message: "Erro" } });
    const seen = [];
    const fetchImpl = makeFetch({ post: { status: 422, body: { message: "Erro" } } });
    let calls = 0;
    const limited = () => createShippingExportHandlers({
      db,
      collectionLojas: "lojas",
      canManageStoreConfigServerSide: async () => true,
      checkRateLimit: async (name, id) => {
        seen.push(name);
        calls += 1;
        if (calls > 2) throw Object.assign(new Error("limit"), { code: "resource-exhausted" });
      },
      getCallableIdentifier: () => "uid-1",
      fetchWithTimeout: fetchImpl,
      request: { auth: { uid: "uid-1", token: {} }, data: { lojaId: STORE_A, orderId: ORDER } },
      cutoverMs: CUTOVER_MS,
    }).retryShippingExport();
    assert.equal((await limited()).status, SHIPPING_EXPORT_STATUS.FAILED);
    assert.equal((await limited()).status, SHIPPING_EXPORT_STATUS.FAILED);
    for (let i = 0; i < 4; i++) await assert.rejects(limited(), (e) => e.code === "resource-exhausted");
    assert.equal(fetchImpl.posts().length, 2);
    assert.ok(seen.every((n) => n === "retryShippingExport"));
    assert.equal(exportDoc(db).attempts, 3);
  });

  it("duplo clique no retry genérico: só um POST (lease da reserva)", async () => {
    const db = await seed422(order(), { status: 422, body: { message: "Erro" } });
    const fetchImpl = makeFetch();
    const results = await Promise.allSettled([retryCallable(db, fetchImpl), retryCallable(db, fetchImpl)]);
    assert.equal(fetchImpl.posts().length, 1);
    assert.ok(results.some((r) => r.status === "fulfilled" && r.value.status === SHIPPING_EXPORT_STATUS.EXPORTED));
    assert.equal(exportDoc(db).attempts, 2);
  });
});

describe("corrigir endereço do pré-pedido (callable)", () => {
  it("valida entrada com a mesma regra interna e mensagens por campo", () => {
    assert.deepEqual(validateDeliveryAddressInput({ ...VALID_EDIT }).address, {
      ...VALID_EDIT, postalCode: "20040020",
    });
    const bad = validateDeliveryAddressInput({ ...VALID_EDIT, street: " R ", district: "C" });
    assert.equal(bad.code, SHIPPING_EXPORT_ERROR.RECIPIENT_ADDRESS_INVALID);
    assert.deepEqual(bad.fields, ["street", "district"]);
    assert.equal(bad.message, "Informe o nome completo da rua.");
    assert.deepEqual(validateDeliveryAddressInput({ ...VALID_EDIT, street: "Ru" }).fields, ["street"]);
    assert.deepEqual(validateDeliveryAddressInput({ ...VALID_EDIT, state: "XX" }).fields, ["state"]);
    assert.deepEqual(validateDeliveryAddressInput({ ...VALID_EDIT, postalCode: "123" }).fields, ["postalCode"]);
    assert.deepEqual(validateDeliveryAddressInput({ ...VALID_EDIT, state: "SP" }).fields, ["postalCode", "state"]);
    assert.deepEqual(validateDeliveryAddressInput(null).ok, false);
  });

  it("admin da mesma loja edita; auditoria só com hashes e nomes de campos", async () => {
    const db = await seed422();
    const lines = [];
    const orig = console.log;
    console.log = (...a) => lines.push(a.join(" "));
    let res;
    try {
      res = await editCallable(db, { ...VALID_EDIT, number: "200" });
    } finally {
      console.log = orig;
    }
    assert.equal(res.ok, true);
    assert.deepEqual(res.changedFields, ["street", "number"]);
    assert.equal(res.quoteValid, true);
    const end = orderDoc(db).cliente.endereco;
    assert.equal(end.rua, "Avenida Rio Branco");
    assert.equal(end.numero, "200");
    assert.equal(end.cep, "20040-020");
    assert.equal(orderDoc(db).cliente.nome, "Maria Cliente", "outros dados do cliente preservados");
    const audits = auditDocs(db);
    assert.equal(audits.length, 1);
    assert.deepEqual(Object.keys(audits[0]).sort(), ["actorHash", "at", "changedFields", "event", "orderHash", "storeHash"]);
    assert.deepEqual(audits[0].changedFields, ["street", "number"]);
    for (const k of ["orderHash", "storeHash", "actorHash"]) assert.match(audits[0][k], /^[0-9a-f]{12}$/);
    assert.equal(audits[0].event, "delivery_address_edited");
    const values = ["Avenida Rio Branco", "Av Rio Branco", "Centro", "Rio de Janeiro", "ap 3", ...PII, "uid-1", ORDER, STORE_A];
    for (const v of values) assert.ok(!JSON.stringify(audits[0]).includes(v), `auditoria contém ${v}`);
    const out = lines.join("\n");
    assert.match(out, /"changedFields":\["street","number"\]/);
    for (const v of values) assert.ok(!out.includes(v), `log contém ${v}`);
  });

  it("sem alteração real: nada é gravado", async () => {
    const db = await seed422();
    const writes = db.writes.length;
    const res = await editCallable(db, {
      street: "Av Rio Branco", number: "100", complement: "ap 3", district: "Centro",
      city: "Rio de Janeiro", state: "RJ", postalCode: "20040020",
    });
    assert.deepEqual(res.changedFields, []);
    assert.equal(db.writes.length, writes);
    assert.equal(auditDocs(db).length, 0);
  });

  it("pedido nunca exportado pode ser editado", async () => {
    const db = newDb({ ...storeDocs({ flag: false }) });
    db.docs.set(ORDER_PATH, withStreet(order(), "R"));
    const res = await editCallable(db, VALID_EDIT);
    assert.deepEqual(res.changedFields, ["street"]);
    assert.equal(exportDoc(db), undefined, "não cria ledger");
  });

  it("vendedor / usuário sem permissão não edita", async () => {
    const db = await seed422();
    const before = orderDoc(db);
    await assert.rejects(editCallable(db, VALID_EDIT, { allowed: false }), (e) => e.code === "permission-denied");
    assert.equal(orderDoc(db), before);
    assert.equal(auditDocs(db).length, 0);
  });

  it("cross-tenant: admin da loja B não edita pedido da loja A", async () => {
    const db = await seed422();
    const before = orderDoc(db);
    const onlyB = async ({ lojaId }) => lojaId === STORE_B;
    await assert.rejects(editCallable(db, VALID_EDIT, { canManage: onlyB }), (e) => e.code === "permission-denied");
    await assert.rejects(editCallable(db, VALID_EDIT, { canManage: onlyB, lojaId: STORE_B }), (e) => e.code === "not-found");
    assert.equal(orderDoc(db), before);
    assert.equal(auditDocs(db).length, 0);
  });

  it("envio já exportado, em andamento ou incerto: edição recusada", async () => {
    for (const status of [SHIPPING_EXPORT_STATUS.EXPORTED, SHIPPING_EXPORT_STATUS.UNKNOWN, SHIPPING_EXPORT_STATUS.EXPORTING]) {
      const db = newDb({ ...storeDocs() });
      db.docs.set(ORDER_PATH, paidAfter(order()));
      db.docs.set(`lojas/${STORE_A}/shipping_preorders/${shippingExportDocId("melhor_envio", ORDER)}`, {
        status, leaseUntil: Timestamp.fromMillis(Date.now() + 60_000),
      });
      await assert.rejects(editCallable(db, VALID_EDIT),
        (e) => e.code === "failed-precondition" && e.details?.code === "SHIPPING_ADDRESS_EDIT_NOT_ALLOWED", status);
    }
  });

  it("endereço inválido na edição é recusado com campos, sem gravar", async () => {
    const db = await seed422();
    const before = orderDoc(db);
    await assert.rejects(editCallable(db, { ...VALID_EDIT, street: "R" }),
      (e) => e.code === "invalid-argument" && e.details?.code === "RECIPIENT_ADDRESS_INVALID"
        && JSON.stringify(e.details.fields) === JSON.stringify(["street"]));
    assert.equal(orderDoc(db), before);
  });
});

function validateSenderReason(sender) {
  const built = buildShippingOrder({
    order: order(), storeId: STORE_A, orderId: ORDER, provider: "melhor_envio", sender,
    quote: { provider: "melhor_envio", providerPackage: ME_PACKAGE },
  });
  return built.ok ? null : built.reason;
}
