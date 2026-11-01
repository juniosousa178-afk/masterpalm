/**
 * Exportação automática de envio (Melhor Envio / SuperFrete) após pedido confirmado.
 *
 * - Gatilho: transição do pré-pedido para `paid` (webhook MP, verificado pelo marcador
 *   `_mp_webhook_processed`) ou para `confirmado` com `vendaId` (lojista; update só admin nas rules).
 * - Serviço, preço, prazo e pacote vêm do recibo de cotação do servidor (`shipping_quotes`);
 *   nada do navegador define o que é enviado ao provedor.
 * - Idempotente: operationId `shipping:{provider}:{storeId}:{orderId}`, reserva transacional com lease.
 *   O Melhor Envio não documenta chave de idempotência nem busca por referência externa: um POST
 *   com resultado incerto vira `unknown` e só o lojista decide (verificou o carrinho) se reenvia.
 * - Sem compra de etiqueta; sem escrita de estoque, venda, pagamento ou total.
 * - Credenciais só da própria loja (`config/fretes_secrets`); nunca da plataforma.
 */

import { createHash } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import {
  FRETES_PUBLIC_DOC,
  FRETES_SECRETS_DOC,
  normalizeCep,
  isValidCep,
  detectLegacySuperFreteToken,
  buildCartPayload,
} from "./superFreteIntegration.js";
import {
  detectLegacyMelhorEnvioToken,
  getMelhorEnvioApiBase,
  buildMelhorEnvioHeaders,
} from "./melhorEnvioIntegration.js";
import {
  SHIPPING_PREORDER_COL,
  SHIPPING_PROVIDER,
  resolveShippingProviderFromOrder,
  executeSuperFreteCartPost,
  buildShippingPreOrderDocId,
} from "./shippingPreOrder.js";
import {
  SHIPPING_QUOTE_ERROR,
  SHIPPING_MODEL,
  SHIPPING_MODEL_VERSION,
  classifyShippingModel,
  loadCanonicalShippingQuote,
} from "./shippingQuoteReceipt.js";

export const SHIPPING_EXPORT_SCHEMA = 2;
export const SHIPPING_EXPORT_LEASE_MS = 5 * 60 * 1000;
export const SHIPPING_AUTO_EXPORT_CUTOVER_ENV = "SHIPPING_AUTO_EXPORT_CUTOVER_UTC";
/** Só UTC explícito (sufixo Z); sem fuso local implícito. */
export const SHIPPING_CUTOVER_UTC_PATTERN = "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?Z$";
const SHIPPING_CUTOVER_UTC_RE = new RegExp(SHIPPING_CUTOVER_UTC_PATTERN);
const WEBHOOK_PROCESSED_COL = "_mp_webhook_processed";
/** Contrato de exportação SuperFrete ainda não homologado para o MasterPalm. */
export const SUPERFRETE_MASTERPALM_EXPORT_CONTRACT_VERIFIED = false;

export const SHIPPING_EXPORT_STATUS = {
  PENDING: "pending",
  EXPORTING: "exporting",
  EXPORTED: "exported",
  FAILED: "failed",
  UNKNOWN: "unknown",
  NOT_REQUIRED: "not_required",
};

export const SHIPPING_EXPORT_ERROR = {
  PROVIDER_ACCOUNT_NOT_CONNECTED: "PROVIDER_ACCOUNT_NOT_CONNECTED",
  LEGACY_TOKEN_NEEDS_ROTATION: "LEGACY_TOKEN_NEEDS_ROTATION",
  PROVIDER_EXPORT_CONTRACT_NOT_VERIFIED: "PROVIDER_EXPORT_CONTRACT_NOT_VERIFIED",
  SHIPPING_DOCUMENT_DATA_REQUIRED: "SHIPPING_DOCUMENT_DATA_REQUIRED",
  SENDER_DATA_REQUIRED: "SENDER_DATA_REQUIRED",
  RECIPIENT_DATA_INCOMPLETE: "RECIPIENT_DATA_INCOMPLETE",
  RECIPIENT_ADDRESS_INVALID: "RECIPIENT_ADDRESS_INVALID",
  SHIPPING_RETRY_DATA_UNCHANGED: "SHIPPING_RETRY_DATA_UNCHANGED",
  SHIPPING_ADDRESS_EDIT_NOT_ALLOWED: "SHIPPING_ADDRESS_EDIT_NOT_ALLOWED",
  SENDER_IDENTITY_AMBIGUOUS: "SENDER_IDENTITY_AMBIGUOUS",
  SENDER_PERSON_TYPE_INVALID: "SENDER_PERSON_TYPE_INVALID",
  SENDER_CPF_REQUIRED: "SENDER_CPF_REQUIRED",
  SENDER_CNPJ_REQUIRED: "SENDER_CNPJ_REQUIRED",
  PROVIDER_PAYLOAD_INVALID: "PROVIDER_PAYLOAD_INVALID",
  PROVIDER_AUTH_FAILED: "PROVIDER_AUTH_FAILED",
  PROVIDER_VALIDATION_FAILED: "PROVIDER_VALIDATION_FAILED",
  PROVIDER_RATE_LIMITED: "PROVIDER_RATE_LIMITED",
  PROVIDER_UNAVAILABLE: "PROVIDER_UNAVAILABLE",
  PROVIDER_UNREACHABLE: "PROVIDER_UNREACHABLE",
  PROVIDER_RESPONSE_INVALID: "PROVIDER_RESPONSE_INVALID",
  EXPORT_FAILED: "EXPORT_FAILED",
  ...SHIPPING_QUOTE_ERROR,
};

export const SHIPPING_EXPORT_TRIGGER = {
  PAYMENT_APPROVED: "payment_approved",
  MERCHANT_CONFIRMED: "merchant_confirmed",
  MERCHANT_RETRY: "merchant_retry",
};

/** Decisão do lojista após conferir o carrinho do provedor (resultado incerto). */
export const SHIPPING_EXPORT_RESOLUTION = {
  NOT_IN_CART: "not_in_cart",
  ALREADY_IN_CART: "already_in_cart",
};

export const SHIPPING_AUTO_EXPORT_FLAG = {
  [SHIPPING_PROVIDER.MELHOR_ENVIO]: "shippingAutoExportMelhorEnvio",
  [SHIPPING_PROVIDER.SUPERFRETE]: "shippingAutoExportSuperFrete",
};

/** Status do pedido que já representam pedido confirmado (não disparam nova exportação). */
const CONFIRMED_ORDER_STATUSES = new Set([
  "confirmado",
  "paid",
  "pago",
  "aprovado",
  "embalando",
  "em_preparacao",
  "enviado",
  "entregue",
  "finalizado",
]);
const CANCELLED_ORDER_STATUSES = new Set(["cancelado", "cancelled", "canceled"]);
const NO_SHIPMENT_TIPOS = new Set(["retirada", "local", "combinar", "manual"]);
/** Erros de conexão em que a requisição não chegou ao provedor (nada pode ter sido criado). */
const PRE_CONNECT_ERROR_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]);

const str = (v) => String(v ?? "").trim();
const digits = (v) => str(v).replace(/\D/g, "");
const normStatus = (v) => str(v).toLowerCase();

export function shippingExportOperationId(provider, storeId, orderId) {
  const p = str(provider);
  const s = str(storeId);
  const o = str(orderId);
  if (!p || !s || !o) return "";
  return `shipping:${p}:${s}:${o}`;
}

/** Documento do ledger (coleção `shipping_preorders`, escrita só via Admin SDK). */
export function shippingExportDocId(provider, orderId) {
  const p = str(provider);
  const o = str(orderId);
  if (!p || !o) return "";
  return `export_${p}_${o}`.slice(0, 150);
}

export function shortHash(value) {
  const v = str(value);
  if (!v) return null;
  return createHash("sha256").update(v).digest("hex").slice(0, 12);
}

export function emitShippingExportLog(fields) {
  const entry = {
    event: "SHIPPING_EXPORT",
    provider: fields.provider ?? null,
    storeHash: shortHash(fields.storeId),
    orderHash: shortHash(fields.orderId),
    operationHash: shortHash(fields.operationId),
    status: fields.status ?? null,
    providerStatus: fields.providerStatus ?? null,
    durationMs: fields.durationMs ?? null,
    errorCode: fields.errorCode ?? null,
    trigger: fields.trigger ?? null,
    reason: fields.reason ?? null,
    errorClass: fields.errorDetails?.errorClass ?? null,
    rejectedFields: fields.errorDetails?.fieldPaths ?? null,
    errorCount: fields.errorDetails?.errorCount ?? null,
  };
  console.log(JSON.stringify(entry));
}

export function parseShippingCutoverUtc(raw) {
  const s = str(raw);
  if (!s || !SHIPPING_CUTOVER_UTC_RE.test(s)) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Só pedidos do modelo com recibo (`createTime >= corte`) exportam. Legado, corte ausente ou
 * `createTime` desconhecido nunca exportam (mesma classificação do pagamento).
 */
export function evaluateShippingCutover({ createTimeMs, cutoverMs }) {
  const { model, reason } = classifyShippingModel({ createTimeMs, cutoverMs });
  if (model === SHIPPING_MODEL.LEGACY) return { ok: false, reason: "historical_order" };
  if (reason !== "created_at_or_after_cutover") return { ok: false, reason };
  return { ok: true };
}

/**
 * Transição que confirma o pedido. Não confia em campos gravados na criação (create público):
 * só transições em update (rules: admin da loja ou Admin SDK).
 */
export function detectShippingExportTrigger(before = {}, after = {}) {
  const b = before && typeof before === "object" ? before : {};
  const a = after && typeof after === "object" ? after : {};
  const afterStatus = normStatus(a.status);
  const beforeStatus = normStatus(b.status);
  if (CANCELLED_ORDER_STATUSES.has(afterStatus)) return null;

  if (beforeStatus !== "paid" && afterStatus === "paid" && str(a.paymentId)) {
    return { trigger: SHIPPING_EXPORT_TRIGGER.PAYMENT_APPROVED, paymentId: str(a.paymentId) };
  }
  if (
    !CONFIRMED_ORDER_STATUSES.has(beforeStatus)
    && afterStatus === "confirmado"
    && str(a.vendaId)
  ) {
    return { trigger: SHIPPING_EXPORT_TRIGGER.MERCHANT_CONFIRMED };
  }
  return null;
}

/** Retirada / combinar / frete manual / sem provedor integrado → nada a exportar. */
export function classifyShippingRequirement(order = {}) {
  const status = normStatus(order.status);
  if (CANCELLED_ORDER_STATUSES.has(status)) {
    return { required: false, reason: "order_cancelled" };
  }
  const frete = order.frete && typeof order.frete === "object" ? order.frete : {};
  const tipo = normStatus(frete.tipo);
  if (NO_SHIPMENT_TIPOS.has(tipo)) return { required: false, reason: "no_shipment" };
  const provider = resolveShippingProviderFromOrder(order);
  if (!provider) return { required: false, reason: "provider_not_integrated" };
  return { required: true, provider };
}

function money(v) {
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

/** Tipo do remetente escolhido pela loja (`sender.personType`); só estes valores. */
export const SENDER_PERSON_TYPE = { PF: "pf", PJ: "pj" };
const SENDER_PERSON_TYPES = new Set(Object.values(SENDER_PERSON_TYPE));

export function isValidCpfDigits(value) {
  const s = digits(value);
  if (s.length !== 11 || /^(\d)\1{10}$/.test(s)) return false;
  const check = (len) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(s[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return (r === 10 ? 0 : r) === Number(s[len]);
  };
  return check(9) && check(10);
}

/**
 * CNPJ numérico antigo ou alfanumérico (Receita Federal): 12 posições A-Z/0-9 + 2 DVs numéricos.
 * Forma canônica: maiúsculas, sem pontuação, letras preservadas; sempre string.
 */
export function normalizeCnpj(value) {
  return str(value).toUpperCase().replace(/[^0-9A-Z]/g, "");
}

const CNPJ_SHAPE = /^[0-9A-Z]{12}[0-9]{2}$/;

export const isCnpjShape = (value) => typeof value === "string" && CNPJ_SHAPE.test(value);

/** DV módulo 11; cada caractere vale `código ASCII - 48` (dígitos 0-9, A=17 … Z=42). */
export function isValidCnpj(value) {
  const s = normalizeCnpj(value);
  if (!CNPJ_SHAPE.test(s) || /^(.)\1{13}$/.test(s)) return false;
  const check = (len) => {
    const weights = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((acc, w, i) => acc + (s.charCodeAt(i) - 48) * w, 0);
    const r = sum % 11;
    return (r < 2 ? 0 : 11 - r) === Number(s[len]);
  };
  return check(12) && check(13);
}

/**
 * Remetente cadastrado pela loja (`fretes_secrets.sender`); nenhum valor padrão inventado.
 * Com `personType` explícito, o documento do tipo é obrigatório e válido (o outro pode
 * continuar guardado, mas não é usado). Sem `personType`: CPF ou CNPJ (cadastro antigo).
 */
export function validateSender(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const rawType = s.personType;
  const personType = rawType === undefined || rawType === null || rawType === "" ? null : rawType;
  if (personType !== null && !SENDER_PERSON_TYPES.has(personType)) {
    return { ok: false, code: SHIPPING_EXPORT_ERROR.SENDER_DATA_REQUIRED, reason: "person_type_invalid" };
  }
  const sender = {
    name: str(s.name),
    document: digits(s.document),
    companyDocument: normalizeCnpj(s.companyDocument),
    stateRegister: str(s.stateRegister).toUpperCase(),
    phone: digits(s.phone),
    postalCode: normalizeCep(s.postalCode),
    address: str(s.address),
    number: str(s.number),
    complement: str(s.complement),
    district: str(s.district),
    city: str(s.city),
    state: str(s.state).toUpperCase(),
    shippingDocument: str(s.shippingDocument) === "nota_fiscal" ? "nota_fiscal" : "declaracao_conteudo",
    ...(personType ? { personType } : {}),
  };
  if (personType === SENDER_PERSON_TYPE.PF && !isValidCpfDigits(sender.document)) {
    return { ok: false, code: SHIPPING_EXPORT_ERROR.SENDER_DATA_REQUIRED, reason: "cpf_required" };
  }
  if (personType === SENDER_PERSON_TYPE.PJ && !isValidCnpj(sender.companyDocument)) {
    return { ok: false, code: SHIPPING_EXPORT_ERROR.SENDER_DATA_REQUIRED, reason: "cnpj_required" };
  }
  const hasDoc = sender.document.length === 11 || isCnpjShape(sender.companyDocument);
  if (
    !sender.name
    || !hasDoc
    || !isValidCep(sender.postalCode)
    || !sender.address
    || !sender.number
    || !sender.district
    || !sender.city
    || sender.state.length !== 2
  ) {
    return { ok: false, code: SHIPPING_EXPORT_ERROR.SENDER_DATA_REQUIRED, reason: "incomplete" };
  }
  return { ok: true, sender };
}

const isCpfShape = (value) => /^\d{11}$/.test(value);

/** CPF (11 dígitos) ou CNPJ canônico (numérico ou alfanumérico) do destinatário. */
function normalizeTaxId(value) {
  const cpf = digits(value);
  return cpf.length === 11 && !/[A-Za-z]/.test(str(value)) ? cpf : normalizeCnpj(value);
}

/** Destinatário: o carrinho do Melhor Envio exige documento e bairro. */
export function buildRecipient(order = {}) {
  const cliente = order.cliente && typeof order.cliente === "object" ? order.cliente : {};
  const e = cliente.endereco && typeof cliente.endereco === "object" ? cliente.endereco : {};
  const recipient = {
    name: str(cliente.nome),
    document: normalizeTaxId(cliente.cpf),
    phone: digits(cliente.telefone),
    postalCode: normalizeCep(e.cep),
    address: str(e.rua ?? e.logradouro),
    number: str(e.numero),
    complement: str(e.complemento),
    district: str(e.bairro),
    city: str(e.cidade),
    state: str(e.estado ?? e.uf).toUpperCase(),
  };
  if (
    !recipient.name
    || (!isCpfShape(recipient.document) && !isCnpjShape(recipient.document))
    || !isValidCep(recipient.postalCode)
    || !recipient.address
    || !recipient.number
    || !recipient.district
    || !recipient.city
    || recipient.state.length !== 2
  ) {
    return { ok: false, code: SHIPPING_EXPORT_ERROR.RECIPIENT_DATA_INCOMPLETE };
  }
  return { ok: true, recipient };
}

export function sanitizeProductName(raw) {
  const cleaned = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "Produto";
}

export function buildShipmentItems(order = {}) {
  const itens = Array.isArray(order.itens) ? order.itens : [];
  return itens
    .map((raw) => {
      const it = raw && typeof raw === "object" ? raw : {};
      const quantity = Math.max(1, Math.round(Number(it.quantidade ?? it.qty ?? 1) || 1));
      const unit = money(it.precoUnitario ?? it.preco)
        ?? (money(it.total) != null ? Math.round((money(it.total) / quantity) * 100) / 100 : 0);
      return { name: sanitizeProductName(it.nome ?? it.name), quantity, unitValue: unit };
    })
    .filter((it) => it.quantity > 0);
}

function validProviderPackage(pp) {
  if (!pp || typeof pp !== "object") return null;
  const pkg = {
    weight: Number(pp.weight),
    height: Number(pp.height),
    width: Number(pp.width),
    length: Number(pp.length),
  };
  return Object.values(pkg).every((v) => Number.isFinite(v) && v > 0) ? pkg : null;
}

/**
 * Modelo canônico independente do provedor. `quote` = recibo validado
 * (`loadCanonicalShippingQuote`); pacote e seguro são exatamente os cotados.
 */
export function buildShippingOrder({ order, storeId, orderId, provider, sender, quote }) {
  if (!quote || quote.provider !== provider) return { ok: false, code: SHIPPING_EXPORT_ERROR.MISSING };
  const pkg = validProviderPackage(quote.providerPackage);
  if (!pkg) return { ok: false, code: SHIPPING_EXPORT_ERROR.MISSING };
  const rec = buildRecipient(order);
  if (!rec.ok) return rec;
  const snd = validateSender(sender);
  if (!snd.ok) return snd;
  const nf = order.notaFiscal && typeof order.notaFiscal === "object" ? order.notaFiscal : {};
  const isInvoice = snd.sender.shippingDocument === "nota_fiscal";
  if (isInvoice && (digits(nf.chave).length !== 44 || !snd.sender.stateRegister
    || snd.sender.stateRegister === "ISENTO")) {
    return { ok: false, code: SHIPPING_EXPORT_ERROR.SHIPPING_DOCUMENT_DATA_REQUIRED };
  }
  const items = buildShipmentItems(order);
  if (items.length === 0) {
    return { ok: false, code: SHIPPING_EXPORT_ERROR.SHIPPING_DOCUMENT_DATA_REQUIRED };
  }
  return {
    ok: true,
    shippingOrder: {
      provider,
      storeId,
      orderId,
      operationId: shippingExportOperationId(provider, storeId, orderId),
      shippingQuoteId: quote.shippingQuoteId,
      serviceId: quote.serviceId,
      serviceName: quote.serviceName,
      carrierName: quote.carrierName,
      quotedPrice: quote.quotedPrice,
      quotedDeadlineDays: quote.deadlineDays,
      chargedPrice: quote.chargedPrice,
      package: pkg,
      recipient: rec.recipient,
      sender: snd.sender,
      items,
      insuranceValue: quote.insuranceValue,
      shippingDocument: snd.sender.shippingDocument,
      invoiceKey: isInvoice ? digits(nf.chave) : null,
    },
  };
}

/** Resumo exibido ao lojista (sem PII). Com recibo válido, dados vêm só do recibo. */
export function shippingSummaryFromOrder(order, provider, quote = null) {
  const frete = order.frete && typeof order.frete === "object" ? order.frete : {};
  if (quote) {
    return {
      provider,
      serviceId: quote.serviceId,
      serviceName: quote.serviceName ?? null,
      carrierName: quote.carrierName ?? null,
      price: quote.chargedPrice,
      quotedPrice: quote.quotedPrice,
      deadline: quote.deadlineDays ?? null,
      shippingQuoteId: quote.shippingQuoteId,
    };
  }
  return {
    provider,
    serviceId: str(frete.service_id ?? frete.servico_id) || null,
    serviceName: str(frete.nome) || null,
    carrierName: null,
    price: money(frete.valor),
    quotedPrice: null,
    deadline: null,
    shippingQuoteId: null,
  };
}

// ---------------------------------------------------------------------------
// Provedores
// ---------------------------------------------------------------------------

export const SENDER_IDENTITY = { PF: "pf", PJ: "pj", AMBIGUOUS: "ambiguous", MISSING: "missing" };

/**
 * Tipo do remetente para o Melhor Envio (PF só `document`; PJ só `company_document`).
 * `sender.personType` salvo pela loja é a autoridade; o documento do outro tipo é ignorado.
 * Cadastro antigo sem `personType`: só CPF → PF; só CNPJ → PJ; CPF e CNPJ juntos → ambíguo
 * (falha fechado, sem escolher um); nenhum → ausente.
 * Independe de `shippingDocument`: declaração de conteúdo não torna uma PJ em PF.
 */
export function resolveSenderIdentity(sender) {
  const cpf = digits(sender?.document);
  const cnpj = normalizeCnpj(sender?.companyDocument);
  const hasCpf = cpf.length === 11;
  const hasCnpj = isCnpjShape(cnpj);
  const explicit = sender?.personType;
  if (explicit === SENDER_PERSON_TYPE.PF) {
    return hasCpf
      ? { type: SENDER_IDENTITY.PF, document: cpf, source: "explicit" }
      : { type: SENDER_IDENTITY.MISSING, source: "explicit" };
  }
  if (explicit === SENDER_PERSON_TYPE.PJ) {
    return hasCnpj
      ? { type: SENDER_IDENTITY.PJ, document: cnpj, source: "explicit" }
      : { type: SENDER_IDENTITY.MISSING, source: "explicit" };
  }
  if (explicit !== undefined && explicit !== null && explicit !== "") {
    return { type: SENDER_IDENTITY.MISSING, source: "explicit" };
  }
  if (hasCpf && hasCnpj) return { type: SENDER_IDENTITY.AMBIGUOUS, source: "legacy" };
  if (hasCnpj) return { type: SENDER_IDENTITY.PJ, document: cnpj, source: "legacy" };
  if (hasCpf) return { type: SENDER_IDENTITY.PF, document: cpf, source: "legacy" };
  return { type: SENDER_IDENTITY.MISSING, source: "legacy" };
}

/**
 * `POST /api/v2/me/cart` (doc. "Inserir fretes no carrinho"): products com quantity/unitary_value
 * em string; volumes = pacote cotado; NF exige `options.invoice.key` + `from.state_register`.
 * `options.tags` é só identificação visível no painel (a API não busca por tag).
 */
export function buildMelhorEnvioCartRequest(so) {
  const isInvoice = so.shippingDocument === "nota_fiscal";
  const identity = resolveSenderIdentity(so.sender);
  const from = {
    name: so.sender.name,
    phone: so.sender.phone || undefined,
    address: so.sender.address,
    complement: so.sender.complement || undefined,
    number: so.sender.number,
    district: so.sender.district,
    city: so.sender.city,
    state_abbr: so.sender.state,
    country_id: "BR",
    postal_code: so.sender.postalCode,
    document: identity.type === SENDER_IDENTITY.PF ? identity.document : undefined,
    company_document: identity.type === SENDER_IDENTITY.PJ ? identity.document : undefined,
    state_register: isInvoice && identity.type !== SENDER_IDENTITY.PF ? so.sender.stateRegister : undefined,
  };

  const to = {
    name: so.recipient.name,
    phone: so.recipient.phone || undefined,
    document: isCpfShape(so.recipient.document) ? so.recipient.document : undefined,
    company_document: isCnpjShape(so.recipient.document) ? so.recipient.document : undefined,
    address: so.recipient.address,
    complement: so.recipient.complement || undefined,
    number: so.recipient.number,
    district: so.recipient.district,
    city: so.recipient.city,
    state_abbr: so.recipient.state,
    country_id: "BR",
    postal_code: so.recipient.postalCode,
  };

  const options = {
    insurance_value: so.insuranceValue,
    receipt: false,
    own_hand: false,
    reverse: false,
    non_commercial: !isInvoice,
    platform: "MasterPalm",
    tags: [{ tag: so.operationId }],
  };
  if (isInvoice) options.invoice = { key: so.invoiceKey };

  return JSON.parse(JSON.stringify({
    service: Number(so.serviceId),
    from,
    to,
    products: so.items.map((it) => ({
      name: it.name,
      quantity: String(it.quantity),
      unitary_value: it.unitValue.toFixed(2),
    })),
    volumes: [{
      height: so.package.height,
      width: so.package.width,
      length: so.package.length,
      weight: so.package.weight,
    }],
    options,
  }));
}

export function buildSuperFreteCartRequest(so) {
  return buildCartPayload({
    servicoId: Number(so.serviceId),
    from: {
      name: so.sender.name,
      address: so.sender.address,
      number: so.sender.number,
      complement: so.sender.complement || undefined,
      district: so.sender.district,
      city: so.sender.city,
      state_abbr: so.sender.state,
      postal_code: so.sender.postalCode,
      document: so.sender.companyDocument || so.sender.document,
    },
    to: {
      name: so.recipient.name,
      address: so.recipient.address,
      number: so.recipient.number,
      complement: so.recipient.complement || undefined,
      district: so.recipient.district,
      city: so.recipient.city,
      state_abbr: so.recipient.state,
      postal_code: so.recipient.postalCode,
      document: so.recipient.document,
    },
    package: so.package,
    products: so.items.map((it) => ({
      name: it.name,
      quantity: it.quantity,
      unitary_value: it.unitValue,
    })),
    valorDeclarado: so.insuranceValue,
    pedidoRef: so.operationId,
  });
}

/** Caminho de campo do provedor (`to.address`, `products.0.unitary_value`); nada fora disso é guardado. */
const SAFE_FIELD_PATH_RE = /^[A-Za-z_][A-Za-z0-9_]{0,40}(\.([A-Za-z_][A-Za-z0-9_]{0,40}|\d{1,3})){0,5}$/;
const SAFE_PROVIDER_CODE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/;
const MAX_FIELD_PATHS = 20;

function countMessages(v) {
  if (typeof v === "string") return 1;
  if (Array.isArray(v)) return v.reduce((n, x) => n + countMessages(x), 0);
  return 0;
}

/**
 * Resumo de um erro de validação do provedor. Guarda só nomes de campo, contagem e classe:
 * as mensagens podem repetir valores enviados (nome, documento, endereço) e são descartadas.
 * Formatos documentados: `{"errors": {"to.address": [...]}}` e `{"error": {"volumes": [[...]]}}`.
 */
export function summarizeProviderValidationError(httpStatus, rawText) {
  const summary = {
    source: "provider",
    httpStatus: Number(httpStatus) || null,
    providerErrorCode: null,
    fieldPaths: [],
    errorCount: 0,
    errorClass: "generic",
    providerMessageClass: "generic",
  };
  let parsed;
  try {
    parsed = JSON.parse(String(rawText ?? ""));
  } catch {
    return summary;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return summary;

  const paths = new Set();
  let count = 0;
  const walk = (node, prefix, depth) => {
    if (!node || typeof node !== "object" || Array.isArray(node) || depth > 4) return;
    for (const [key, value] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (value && typeof value === "object" && !Array.isArray(value)) {
        walk(value, path, depth + 1);
        continue;
      }
      count += Math.max(1, countMessages(value));
      if (SAFE_FIELD_PATH_RE.test(path)) paths.add(path);
    }
  };
  walk(parsed.errors, "", 0);
  walk(parsed.error, "", 0);

  const code = [parsed.code, parsed.error_code, parsed.errorCode]
    .find((c) => typeof c === "string" && SAFE_PROVIDER_CODE_RE.test(c));
  summary.providerErrorCode = code ?? null;
  summary.fieldPaths = [...paths].sort().slice(0, MAX_FIELD_PATHS);
  summary.errorCount = count;
  if (summary.fieldPaths.length > 0) {
    summary.errorClass = "field_validation";
    summary.providerMessageClass = "fields";
  }
  return summary;
}

/** Correios (PAC, SEDEX, Mini Envios): o carrinho aceita um único volume por requisição. */
const MELHOR_ENVIO_SINGLE_VOLUME_SERVICES = new Set([1, 2, 17]);
const ME_PARTY_REQUIRED = ["name", "address", "number", "district", "city", "country_id", "postal_code", "state_abbr"];
/**
 * REGRA INTERNA DE QUALIDADE DO MASTERPALM — não é exigência documentada do Melhor Envio
 * nem da SuperFrete. Bloqueia a exportação de endereço de destino claramente incompleto,
 * contando só letras e dígitos (espaços e pontuação de formatação não contam).
 */
export const MASTERPALM_ADDRESS_MIN_LENGTH = { address: 3, district: 2, city: 2 };
export const MASTERPALM_ADDRESS_RULE = "masterpalm_internal_quality";
export const RECIPIENT_ADDRESS_INVALID_MESSAGE =
  "Endereço de entrega incompleto. Corrija os dados do destinatário antes de tentar novamente.";
export const SHIPPING_RETRY_DATA_UNCHANGED_MESSAGE =
  "Os dados rejeitados pelo Melhor Envio ainda não foram alterados. Corrija o endereço antes de tentar novamente.";
export const SHIPPING_RETRY_FIELDS_UNCHANGED_MESSAGE =
  "Os dados recusados pelo provedor de frete ainda não foram alterados. Corrija o pedido ou o remetente antes de tentar novamente.";

export function meaningfulLength(value) {
  return (String(value ?? "").match(/[\p{L}\p{N}]/gu) ?? []).length;
}

/** Destino (modelo canônico `recipient`) contra a regra interna; caminhos no formato `to.*`. */
export function validateRecipientAddressQuality(recipient) {
  const r = recipient && typeof recipient === "object" ? recipient : {};
  const fieldPaths = Object.entries(MASTERPALM_ADDRESS_MIN_LENGTH)
    .filter(([k, min]) => meaningfulLength(r[k]) < min)
    .map(([k]) => `to.${k}`)
    .sort();
  if (fieldPaths.length === 0) return { ok: true };
  return {
    ok: false,
    code: SHIPPING_EXPORT_ERROR.RECIPIENT_ADDRESS_INVALID,
    rule: MASTERPALM_ADDRESS_RULE,
    fieldPaths,
  };
}

/** Campos do destino que o lojista corrige em "Corrigir endereço". */
const RECIPIENT_ADDRESS_FIELD_PATHS = new Set([
  "to.address", "to.number", "to.complement", "to.district", "to.city", "to.state_abbr", "to.postal_code",
]);

/** Raízes da requisição de carrinho (Melhor Envio e SuperFrete) que identificam um campo enviado. */
const PROVIDER_PAYLOAD_ROOTS = new Set([
  "service", "from", "to", "products", "volumes", "volume", "options", "package", "platform", "tag",
]);

/**
 * O provedor apontou ao menos um campo da requisição (`to.address`, `products.0.name`).
 * Erro genérico (sem campos ou só chaves como `message`) não conta: sem campo apontado,
 * não se exige mudança de dado para o lojista tentar de novo.
 */
export function hasSpecificProviderFieldPaths(fieldPaths) {
  return Array.isArray(fieldPaths)
    && fieldPaths.some((p) => typeof p === "string" && PROVIDER_PAYLOAD_ROOTS.has(p.split(".")[0]));
}

/** Falha que só se resolve corrigindo o endereço de entrega do pedido. */
export function requiresAddressCorrection(errorCode, fieldPaths) {
  if (errorCode === SHIPPING_EXPORT_ERROR.RECIPIENT_ADDRESS_INVALID) return true;
  if (errorCode !== SHIPPING_EXPORT_ERROR.PROVIDER_VALIDATION_FAILED
    && errorCode !== SHIPPING_EXPORT_ERROR.RECIPIENT_DATA_INCOMPLETE) return false;
  return Array.isArray(fieldPaths) && fieldPaths.some((p) => RECIPIENT_ADDRESS_FIELD_PATHS.has(p));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * SHA-256 da requisição exata que iria ao provedor (destino, remetente/identidade, produtos,
 * volume, serviço, modo fiscal), em JSON canônico. Só o hash é guardado, nunca a entrada.
 */
export function shippingPayloadFingerprint(provider, shippingOrder) {
  if (!shippingOrder) return null;
  const body = provider === SHIPPING_PROVIDER.MELHOR_ENVIO
    ? buildMelhorEnvioCartRequest(shippingOrder)
    : buildSuperFreteCartRequest(shippingOrder);
  return createHash("sha256")
    .update(`masterpalm:shipping-payload:v1:${str(provider)}\n${canonicalJson(body)}`)
    .digest("hex");
}

/** Faixas de CEP por UF (Correios); o Melhor Envio valida que a UF informada corresponde ao CEP. */
const CEP_RANGES_BY_UF = {
  SP: [[1000, 19999]], RJ: [[20000, 28999]], ES: [[29000, 29999]], MG: [[30000, 39999]],
  BA: [[40000, 48999]], SE: [[49000, 49999]], PE: [[50000, 56999]], AL: [[57000, 57999]],
  PB: [[58000, 58999]], RN: [[59000, 59999]], CE: [[60000, 63999]], PI: [[64000, 64999]],
  MA: [[65000, 65999]], PA: [[66000, 68899]], AP: [[68900, 68999]], AM: [[69000, 69299], [69400, 69899]],
  RR: [[69300, 69399]], AC: [[69900, 69999]], DF: [[70000, 72799], [73000, 73699]],
  GO: [[72800, 72999], [73700, 76799]], RO: [[76800, 76999]], TO: [[77000, 77999]],
  MT: [[78000, 78899]], MS: [[79000, 79999]], PR: [[80000, 87999]], SC: [[88000, 89999]],
  RS: [[90000, 99999]],
};

export function cepMatchesUf(cep, uf) {
  const ranges = CEP_RANGES_BY_UF[str(uf).toUpperCase()];
  const d = digits(cep);
  if (!ranges || d.length !== 8) return false;
  const prefix = Number(d.slice(0, 5));
  return ranges.some(([min, max]) => prefix >= min && prefix <= max);
}

const isPositiveInt = (v) => Number.isInteger(v) && v > 0;
const isMoneyString = (v) => typeof v === "string" && /^\d+(\.\d{1,2})?$/.test(v);

function partyContractViolations(party, label) {
  const p = party && typeof party === "object" ? party : {};
  const out = [];
  for (const k of ME_PARTY_REQUIRED) {
    if (!str(p[k])) out.push(`${label}.${k}`);
  }
  const cepOk = /^\d{8}$/.test(str(p.postal_code));
  const ufOk = /^[A-Z]{2}$/.test(str(p.state_abbr));
  if (str(p.postal_code) && !cepOk) out.push(`${label}.postal_code`);
  if (str(p.state_abbr) && !ufOk) out.push(`${label}.state_abbr`);
  if (cepOk && ufOk && !cepMatchesUf(p.postal_code, p.state_abbr)) out.push(`${label}.state_abbr`);
  const hasCpf = "document" in p;
  const hasCnpj = "company_document" in p;
  if (hasCpf && hasCnpj) {
    out.push(`${label}.document`, `${label}.company_document`);
  } else if (hasCnpj) {
    if (!isCnpjShape(p.company_document)) out.push(`${label}.company_document`);
  } else if (!hasCpf || digits(p.document).length !== 11) {
    out.push(`${label}.document`);
  }
  return out;
}

/**
 * Diagnóstico da regra interna do MasterPalm sobre um corpo já montado (destino e origem).
 * O bloqueio da exportação usa `validateRecipientAddressQuality` (só destino).
 */
export function assessMasterPalmAddressQuality(body) {
  const b = body && typeof body === "object" ? body : {};
  const suspicious = [];
  for (const label of ["to", "from"]) {
    const p = b[label] && typeof b[label] === "object" ? b[label] : {};
    for (const [k, min] of Object.entries(MASTERPALM_ADDRESS_MIN_LENGTH)) {
      if (str(p[k]) && meaningfulLength(p[k]) < min) suspicious.push(`${label}.${k}`);
    }
  }
  return { suspicious: suspicious.sort() };
}

/**
 * Checagem do corpo do `POST /api/v2/me/cart` antes de enviar, só com regras do contrato
 * documentado do Melhor Envio: campos obrigatórios e tipos, documento PF/PJ exclusivo,
 * UF compatível com o CEP, products completo (DC-e), volume único nos Correios, NF x declaração.
 */
export function validateMelhorEnvioCartRequest(body) {
  const b = body && typeof body === "object" ? body : {};
  const contract = [];
  if (!isPositiveInt(b.service)) contract.push("service");
  contract.push(...partyContractViolations(b.from, "from"), ...partyContractViolations(b.to, "to"));

  const products = Array.isArray(b.products) ? b.products : [];
  if (products.length === 0) contract.push("products");
  products.forEach((p, i) => {
    if (!str(p?.name)) contract.push(`products.${i}.name`);
    if (!/^[1-9]\d*$/.test(str(p?.quantity))) contract.push(`products.${i}.quantity`);
    if (!isMoneyString(p?.unitary_value)) contract.push(`products.${i}.unitary_value`);
  });

  const volumes = Array.isArray(b.volumes) ? b.volumes : [];
  if (volumes.length === 0) contract.push("volumes");
  if (MELHOR_ENVIO_SINGLE_VOLUME_SERVICES.has(b.service) && volumes.length > 1) contract.push("volumes");
  volumes.forEach((v, i) => {
    for (const k of ["height", "width", "length"]) {
      if (!isPositiveInt(v?.[k])) contract.push(`volumes.${i}.${k}`);
    }
    if (!(Number(v?.weight) > 0)) contract.push(`volumes.${i}.weight`);
  });

  const o = b.options && typeof b.options === "object" ? b.options : {};
  if (!(Number.isFinite(o.insurance_value) && o.insurance_value >= 0)) contract.push("options.insurance_value");
  for (const k of ["receipt", "own_hand", "reverse", "non_commercial"]) {
    if (typeof o[k] !== "boolean") contract.push(`options.${k}`);
  }
  const stateRegister = str(b.from?.state_register).toUpperCase();
  if (o.non_commercial === true) {
    if ("invoice" in o) contract.push("options.invoice");
    if (stateRegister && stateRegister !== "ISENTO") contract.push("from.state_register");
  } else if (o.non_commercial === false) {
    if (digits(o.invoice?.key).length !== 44) contract.push("options.invoice.key");
    if (!stateRegister || stateRegister === "ISENTO") contract.push("from.state_register");
  }

  if (contract.length > 0) {
    const fieldPaths = [...new Set(contract)].sort();
    const code = fieldPaths.every((f) => f.startsWith("to."))
      ? SHIPPING_EXPORT_ERROR.RECIPIENT_DATA_INCOMPLETE
      : fieldPaths.every((f) => f.startsWith("from."))
        ? SHIPPING_EXPORT_ERROR.SENDER_DATA_REQUIRED
        : SHIPPING_EXPORT_ERROR.PROVIDER_PAYLOAD_INVALID;
    return { ok: false, code, rule: "provider_contract", fieldPaths };
  }
  return { ok: true };
}

/** 4xx determinístico → falha (nada criado); 408/5xx/rede → resultado incerto. */
export function classifyProviderHttpStatus(status) {
  const s = Number(status) || 0;
  if (s === 401 || s === 403) return { outcome: "failed", code: SHIPPING_EXPORT_ERROR.PROVIDER_AUTH_FAILED };
  if (s === 429) return { outcome: "failed", code: SHIPPING_EXPORT_ERROR.PROVIDER_RATE_LIMITED };
  if (s === 408 || s >= 500 || s === 0) {
    return { outcome: "unknown", code: SHIPPING_EXPORT_ERROR.PROVIDER_UNAVAILABLE };
  }
  if (s >= 400) return { outcome: "failed", code: SHIPPING_EXPORT_ERROR.PROVIDER_VALIDATION_FAILED };
  return { outcome: "unknown", code: SHIPPING_EXPORT_ERROR.PROVIDER_RESPONSE_INVALID };
}

/** Exceção de rede: só erros de conexão comprovadamente anteriores ao envio são falha definitiva. */
export function classifyProviderNetworkError(err) {
  const code = str(err?.cause?.code ?? err?.code);
  if (PRE_CONNECT_ERROR_CODES.has(code)) {
    return { outcome: "failed", code: SHIPPING_EXPORT_ERROR.PROVIDER_UNREACHABLE };
  }
  return { outcome: "unknown", code: SHIPPING_EXPORT_ERROR.PROVIDER_UNAVAILABLE };
}

export async function postMelhorEnvioCart({ token, sandbox, body, fetchImpl }) {
  const base = getMelhorEnvioApiBase(sandbox);
  let resp;
  let text;
  try {
    resp = await fetchImpl(`${base}/me/cart`, {
      method: "POST",
      headers: buildMelhorEnvioHeaders(token),
      body: JSON.stringify(body),
    });
  } catch (err) {
    return { ...classifyProviderNetworkError(err), providerStatus: null };
  }
  try {
    text = await resp.text();
  } catch {
    return { outcome: "unknown", code: SHIPPING_EXPORT_ERROR.PROVIDER_UNAVAILABLE, providerStatus: resp.status };
  }
  if (!resp.ok) {
    const classified = classifyProviderHttpStatus(resp.status);
    return {
      ...classified,
      providerStatus: resp.status,
      ...(classified.code === SHIPPING_EXPORT_ERROR.PROVIDER_VALIDATION_FAILED
        ? { errorDetails: summarizeProviderValidationError(resp.status, text) }
        : {}),
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { outcome: "unknown", code: SHIPPING_EXPORT_ERROR.PROVIDER_RESPONSE_INVALID, providerStatus: resp.status };
  }
  const id = str(parsed?.id);
  if (!id) {
    return { outcome: "unknown", code: SHIPPING_EXPORT_ERROR.PROVIDER_RESPONSE_INVALID, providerStatus: resp.status };
  }
  return { outcome: "exported", providerShipmentId: id, providerStatus: resp.status };
}

function readProviderCredentials(secretsDoc, provider) {
  const key = provider === SHIPPING_PROVIDER.MELHOR_ENVIO ? "melhor_envio" : "superfrete";
  const node = secretsDoc?.[key];
  const token = str(node?.token);
  if (!token) return null;
  return { token, sandbox: node?.sandbox === true };
}

/** Melhor Envio: um único POST por tentativa autorizada (sem consulta prévia por referência). */
export async function exportMelhorEnvio({ shippingOrder, credentials, fetchImpl }) {
  return postMelhorEnvioCart({
    token: credentials.token,
    sandbox: credentials.sandbox,
    body: buildMelhorEnvioCartRequest(shippingOrder),
    fetchImpl,
  });
}

/**
 * SuperFrete: contrato de exportação ainda não homologado para o MasterPalm.
 * Produção falha fechado; sandbox permite validar o payload.
 */
/** Sem contrato verificado não há POST, nem com token de sandbox. */
export async function exportSuperFrete({
  shippingOrder, credentials, fetchImpl, contractVerified = SUPERFRETE_MASTERPALM_EXPORT_CONTRACT_VERIFIED,
}) {
  if (contractVerified !== true) {
    return { outcome: "failed", code: SHIPPING_EXPORT_ERROR.PROVIDER_EXPORT_CONTRACT_NOT_VERIFIED };
  }
  const res = await executeSuperFreteCartPost({
    token: credentials.token,
    sandbox: credentials.sandbox,
    body: buildSuperFreteCartRequest(shippingOrder),
    fetchImpl,
  });
  if (res.outcome === "created") {
    return { outcome: "exported", providerShipmentId: res.providerCartId };
  }
  if (res.outcome === "failed") {
    const code = res.errorCode === "PROVIDER_NOT_CONFIGURED"
      ? SHIPPING_EXPORT_ERROR.PROVIDER_AUTH_FAILED
      : SHIPPING_EXPORT_ERROR.PROVIDER_VALIDATION_FAILED;
    return { outcome: "failed", code };
  }
  return { outcome: "unknown", code: SHIPPING_EXPORT_ERROR.PROVIDER_UNAVAILABLE };
}

// ---------------------------------------------------------------------------
// Estado / transações
// ---------------------------------------------------------------------------

function lojaRef(db, collectionLojas, storeId) {
  return db.collection(collectionLojas).doc(storeId);
}

function leaseActive(record, nowMs) {
  const until = record?.leaseUntil;
  if (!until) return false;
  const ms = typeof until.toMillis === "function" ? until.toMillis() : Number(until);
  return Number.isFinite(ms) && ms > nowMs;
}

/** `unknown`, ou `exporting` com lease vencido (processo caiu após o POST): resultado incerto. */
export function isUncertainExportRecord(record, nowMs) {
  const status = record?.status ?? null;
  if (status === SHIPPING_EXPORT_STATUS.UNKNOWN) return true;
  return status === SHIPPING_EXPORT_STATUS.EXPORTING && !leaseActive(record, nowMs);
}

/**
 * Reserva at-most-once. Gatilhos automáticos só criam a primeira tentativa.
 * Nova tentativa: só ação do lojista; após resultado incerto exige `resolution` explícita.
 */
export async function reserveShippingExport({
  db, collectionLojas, storeId, orderId, provider, trigger, summary, nowMs, resolution = null, actorUid = null,
  payloadFingerprint = null,
}) {
  const ref = lojaRef(db, collectionLojas, storeId);
  const exportRef = ref.collection(SHIPPING_PREORDER_COL).doc(shippingExportDocId(provider, orderId));
  const legacyRef = ref.collection(SHIPPING_PREORDER_COL).doc(buildShippingPreOrderDocId(provider, orderId));
  const orderRef = ref.collection("pre_pedidos").doc(orderId);
  const operationId = shippingExportOperationId(provider, storeId, orderId);
  const isRetry = trigger === SHIPPING_EXPORT_TRIGGER.MERCHANT_RETRY;

  return db.runTransaction(async (tx) => {
    const exportSnap = await tx.get(exportRef);
    const legacySnap = await tx.get(legacyRef);
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) return { action: "skip", reason: "order_not_found" };
    const order = orderSnap.data() || {};
    if (CANCELLED_ORDER_STATUSES.has(normStatus(order.status))) {
      return { action: "skip", reason: "order_cancelled" };
    }
    // Pedido do fluxo antigo (carrinho criado na criação do pré-pedido): nunca exporta de novo.
    if (legacySnap.exists || (order.shippingPreOrder && typeof order.shippingPreOrder === "object")) {
      return { action: "skip", reason: "legacy_preorder_exists" };
    }
    const existing = exportSnap.exists ? exportSnap.data() || {} : null;
    const status = existing?.status ?? null;

    if (status === SHIPPING_EXPORT_STATUS.EXPORTED) {
      return { action: "noop", record: existing, operationId };
    }
    if (status === SHIPPING_EXPORT_STATUS.EXPORTING && leaseActive(existing, nowMs)) {
      return { action: "skip", reason: "export_in_progress", record: existing, operationId };
    }
    if (existing && !isRetry) {
      return { action: "skip", reason: "already_attempted", record: existing, operationId };
    }
    // O provedor recusou campos específicos desta mesma requisição: sem dado novo, não há novo POST.
    // Recusa genérica fica só com os limites do retry manual (admin, rate limit, lease).
    if (
      status === SHIPPING_EXPORT_STATUS.FAILED
      && existing?.lastErrorCode === SHIPPING_EXPORT_ERROR.PROVIDER_VALIDATION_FAILED
      && hasSpecificProviderFieldPaths(existing?.lastErrorDetails?.fieldPaths)
      && payloadFingerprint
      && existing?.lastPayloadFingerprint === payloadFingerprint
    ) {
      return { action: "skip", reason: "retry_data_unchanged", record: existing, operationId };
    }
    const now = FieldValue.serverTimestamp();
    if (existing && isUncertainExportRecord(existing, nowMs)) {
      if (resolution === SHIPPING_EXPORT_RESOLUTION.ALREADY_IN_CART) {
        const state = {
          status: SHIPPING_EXPORT_STATUS.EXPORTED,
          operationId,
          providerShipmentId: null,
          reconciledManually: true,
          lastErrorCode: null,
          updatedAt: now,
          exportedAt: now,
        };
        tx.set(exportRef, {
          ...state,
          leaseUntil: null,
          lastErrorDetails: null,
          resolution,
          resolvedByUid: actorUid,
        }, { merge: true });
        tx.set(orderRef, { shipping: { export: state } }, { merge: true });
        return { action: "resolved_manually", operationId };
      }
      if (resolution !== SHIPPING_EXPORT_RESOLUTION.NOT_IN_CART) {
        return { action: "skip", reason: "uncertain_requires_merchant_resolution", record: existing, operationId };
      }
    }

    const attempts = Number(existing?.attempts ?? 0) + 1;
    tx.set(exportRef, {
      schemaVersion: SHIPPING_EXPORT_SCHEMA,
      shippingModelVersion: SHIPPING_MODEL_VERSION,
      kind: "shipping_export",
      operationId,
      provider,
      orderId,
      storeId,
      status: SHIPPING_EXPORT_STATUS.EXPORTING,
      trigger,
      attempts,
      shippingQuoteId: summary?.shippingQuoteId ?? null,
      leaseUntil: Timestamp.fromMillis(nowMs + SHIPPING_EXPORT_LEASE_MS),
      lastAttemptAt: now,
      updatedAt: now,
      lastErrorCode: null,
      lastErrorDetails: null,
      ...(resolution ? { resolution, resolvedByUid: actorUid } : {}),
      ...(existing ? {} : { createdAt: now }),
    }, { merge: true });
    tx.set(orderRef, {
      shipping: {
        ...summary,
        export: {
          status: SHIPPING_EXPORT_STATUS.EXPORTING,
          operationId,
          trigger,
          updatedAt: now,
          lastErrorCode: null,
        },
      },
    }, { merge: true });
    return { action: "reserved", operationId, attempts };
  });
}

export async function finalizeShippingExport({
  db, collectionLojas, storeId, orderId, provider, operationId, result,
}) {
  const ref = lojaRef(db, collectionLojas, storeId);
  const exportRef = ref.collection(SHIPPING_PREORDER_COL).doc(shippingExportDocId(provider, orderId));
  const orderRef = ref.collection("pre_pedidos").doc(orderId);
  const now = FieldValue.serverTimestamp();
  const exported = result.status === SHIPPING_EXPORT_STATUS.EXPORTED;
  const lastErrorCode = exported ? null : result.errorCode ?? SHIPPING_EXPORT_ERROR.EXPORT_FAILED;
  const lastErrorDetails = exported ? null : result.errorDetails ?? null;
  const exportState = {
    status: result.status,
    operationId,
    providerShipmentId: result.providerShipmentId ?? null,
    lastErrorCode,
    addressCorrectionRequired: !exported && requiresAddressCorrection(lastErrorCode, lastErrorDetails?.fieldPaths),
    updatedAt: now,
    ...(exported ? { exportedAt: now, reconciledManually: false } : {}),
  };
  await db.runTransaction(async (tx) => {
    tx.set(exportRef, {
      ...exportState,
      lastErrorDetails,
      lastPayloadFingerprint: result.payloadFingerprint ?? null,
      leaseUntil: null,
    }, { merge: true });
    tx.set(orderRef, { shipping: { export: exportState } }, { merge: true });
  });
  return { ...exportState, lastErrorDetails };
}

async function readStoreShippingConfig(db, collectionLojas, storeId) {
  const ref = lojaRef(db, collectionLojas, storeId).collection("config");
  const [secretsSnap, publicSnap] = await Promise.all([
    ref.doc(FRETES_SECRETS_DOC).get(),
    ref.doc(FRETES_PUBLIC_DOC).get(),
  ]);
  return {
    secrets: secretsSnap.exists ? secretsSnap.data() || {} : {},
    publicFretes: publicSnap.exists ? publicSnap.data() || {} : {},
  };
}

export function isAutoExportEnabled(secretsDoc, provider) {
  const flag = SHIPPING_AUTO_EXPORT_FLAG[provider];
  return !!flag && secretsDoc?.automation?.[flag] === true;
}

/**
 * Exporta um pedido já confirmado. Nunca escreve estoque, venda, pagamento ou total.
 * `orderCreateTimeMs`: `createTime` do documento (servidor), usado na validade do recibo.
 */
export async function exportShippingOrder({
  db, collectionLojas, storeId, orderId, order, orderCreateTimeMs, trigger, fetchImpl,
  now = () => Date.now(), resolution = null, actorUid = null,
}) {
  const started = now();
  const req = classifyShippingRequirement(order);
  if (!req.required) return { skipped: true, reason: req.reason };
  const provider = req.provider;

  const { secrets, publicFretes } = await readStoreShippingConfig(db, collectionLojas, storeId);
  const manualResolution = resolution === SHIPPING_EXPORT_RESOLUTION.ALREADY_IN_CART;
  // A flag liga só os gatilhos automáticos; o retry do lojista é autorizado pelo callable
  // (admin da loja + ledger failed/incerto) e não depende dela.
  const merchantRetry = trigger === SHIPPING_EXPORT_TRIGGER.MERCHANT_RETRY;
  if (!manualResolution && !merchantRetry && !isAutoExportEnabled(secrets, provider)) {
    emitShippingExportLog({ provider, storeId, orderId, trigger, status: "skipped", reason: "feature_disabled" });
    return { skipped: true, reason: "feature_disabled" };
  }

  const quote = await loadCanonicalShippingQuote({
    db, collectionLojas, storeId, provider, order, orderCreateTimeMs, nowMs: now(),
  });
  const built = quote.ok
    ? buildShippingOrder({ order, storeId, orderId, provider, sender: secrets.sender, quote: quote.quote })
    : null;
  const payloadFingerprint = built?.ok ? shippingPayloadFingerprint(provider, built.shippingOrder) : null;

  const reserve = await reserveShippingExport({
    db,
    collectionLojas,
    storeId,
    orderId,
    provider,
    trigger,
    summary: shippingSummaryFromOrder(order, provider, quote.ok ? quote.quote : null),
    nowMs: now(),
    resolution,
    actorUid,
    payloadFingerprint,
  });
  if (reserve.action === "skip" && reserve.reason === "retry_data_unchanged") {
    emitShippingExportLog({
      provider, storeId, orderId, operationId: reserve.operationId, trigger,
      status: "skipped", reason: "retry_data_unchanged",
      errorCode: SHIPPING_EXPORT_ERROR.SHIPPING_RETRY_DATA_UNCHANGED,
    });
    return {
      skipped: true,
      reason: "retry_data_unchanged",
      errorCode: SHIPPING_EXPORT_ERROR.SHIPPING_RETRY_DATA_UNCHANGED,
      addressCorrectionRequired: reserve.record?.addressCorrectionRequired === true,
    };
  }
  if (reserve.action === "noop") {
    return { ok: true, idempotent: true, status: SHIPPING_EXPORT_STATUS.EXPORTED, record: reserve.record };
  }
  if (reserve.action === "resolved_manually") {
    emitShippingExportLog({
      provider, storeId, orderId, operationId: reserve.operationId, trigger,
      status: SHIPPING_EXPORT_STATUS.EXPORTED, reason: "merchant_confirmed_in_cart",
    });
    return { ok: true, status: SHIPPING_EXPORT_STATUS.EXPORTED, reconciledManually: true };
  }
  if (reserve.action !== "reserved") return { skipped: true, reason: reserve.reason };

  const operationId = reserve.operationId;
  const finish = async (result, providerStatus = null) => {
    const state = await finalizeShippingExport({
      db, collectionLojas, storeId, orderId, provider, operationId, result: { ...result, payloadFingerprint },
    });
    emitShippingExportLog({
      provider,
      storeId,
      orderId,
      operationId,
      trigger,
      status: result.status,
      providerStatus,
      errorCode: state.lastErrorCode,
      errorDetails: state.lastErrorDetails,
      durationMs: now() - started,
    });
    return { ok: result.status === SHIPPING_EXPORT_STATUS.EXPORTED, ...state };
  };

  const legacy = provider === SHIPPING_PROVIDER.MELHOR_ENVIO
    ? detectLegacyMelhorEnvioToken(publicFretes, {})
    : detectLegacySuperFreteToken(publicFretes, {});
  if (legacy) {
    return finish({ status: SHIPPING_EXPORT_STATUS.FAILED, errorCode: SHIPPING_EXPORT_ERROR.LEGACY_TOKEN_NEEDS_ROTATION });
  }
  const credentials = readProviderCredentials(secrets, provider);
  if (!credentials) {
    return finish({ status: SHIPPING_EXPORT_STATUS.FAILED, errorCode: SHIPPING_EXPORT_ERROR.PROVIDER_ACCOUNT_NOT_CONNECTED });
  }
  if (!quote.ok) {
    return finish({ status: SHIPPING_EXPORT_STATUS.FAILED, errorCode: quote.code });
  }

  if (!built.ok) {
    return finish({ status: SHIPPING_EXPORT_STATUS.FAILED, errorCode: built.code });
  }
  const addressQuality = validateRecipientAddressQuality(built.shippingOrder.recipient);
  if (!addressQuality.ok) {
    return finish({
      status: SHIPPING_EXPORT_STATUS.FAILED,
      errorCode: addressQuality.code,
      errorDetails: {
        source: "preflight",
        rule: addressQuality.rule,
        fieldPaths: addressQuality.fieldPaths,
        errorCount: addressQuality.fieldPaths.length,
        errorClass: addressQuality.rule,
      },
    });
  }
  if (provider === SHIPPING_PROVIDER.MELHOR_ENVIO) {
    if (resolveSenderIdentity(built.shippingOrder.sender).type === SENDER_IDENTITY.AMBIGUOUS) {
      const fieldPaths = ["from.company_document", "from.document"];
      return finish({
        status: SHIPPING_EXPORT_STATUS.FAILED,
        errorCode: SHIPPING_EXPORT_ERROR.SENDER_IDENTITY_AMBIGUOUS,
        errorDetails: {
          source: "preflight",
          rule: "provider_contract",
          fieldPaths,
          errorCount: fieldPaths.length,
          errorClass: "provider_contract",
        },
      });
    }
    const preflight = validateMelhorEnvioCartRequest(buildMelhorEnvioCartRequest(built.shippingOrder));
    if (!preflight.ok) {
      return finish({
        status: SHIPPING_EXPORT_STATUS.FAILED,
        errorCode: preflight.code,
        errorDetails: {
          source: "preflight",
          rule: preflight.rule,
          fieldPaths: preflight.fieldPaths,
          errorCount: preflight.fieldPaths.length,
          errorClass: preflight.rule,
        },
      });
    }
  }

  let res;
  try {
    res = provider === SHIPPING_PROVIDER.MELHOR_ENVIO
      ? await exportMelhorEnvio({ shippingOrder: built.shippingOrder, credentials, fetchImpl })
      : await exportSuperFrete({ shippingOrder: built.shippingOrder, credentials, fetchImpl });
  } catch {
    res = { outcome: "unknown", code: SHIPPING_EXPORT_ERROR.PROVIDER_UNAVAILABLE };
  }

  if (res.outcome === "exported") {
    return finish(
      { status: SHIPPING_EXPORT_STATUS.EXPORTED, providerShipmentId: res.providerShipmentId },
      res.providerStatus ?? null,
    );
  }
  if (res.outcome === "failed") {
    return finish(
      { status: SHIPPING_EXPORT_STATUS.FAILED, errorCode: res.code, errorDetails: res.errorDetails ?? null },
      res.providerStatus ?? null,
    );
  }
  return finish({ status: SHIPPING_EXPORT_STATUS.UNKNOWN, errorCode: res.code }, res.providerStatus ?? null);
}

/** Pagamento aprovado só vale com o marcador transacional do webhook (Admin SDK). */
export async function verifyPaymentApprovedMarker(db, { paymentId, storeId, orderId }) {
  const id = str(paymentId);
  if (!id || id.includes("/")) return false;
  const snap = await db.collection(WEBHOOK_PROCESSED_COL).doc(id).get();
  if (!snap.exists) return false;
  const m = snap.data() || {};
  return m.status === "applied" && str(m.lojaId) === storeId && str(m.orderId) === orderId;
}

/**
 * Quem gravou `status: confirmado` precisa ser dono/admin desta loja (ou backend via Admin SDK).
 * Repete no servidor o que as rules já exigem (`isStoreAdmin(lojaId)`), pelo `authId` do evento.
 */
export async function authorizeMerchantConfirmation({ authType, authId, storeId, isStoreAdminUid }) {
  if (authType === "service_account") return { ok: true };
  if (authType === "unauthenticated") return { ok: false, reason: "merchant_confirmation_unauthenticated" };
  const uid = str(authId);
  if (!uid || typeof isStoreAdminUid !== "function") {
    return { ok: false, reason: "merchant_confirmation_actor_unknown" };
  }
  let allowed = false;
  try {
    allowed = (await isStoreAdminUid(storeId, uid)) === true;
  } catch {
    allowed = false;
  }
  return allowed ? { ok: true } : { ok: false, reason: "merchant_confirmation_not_store_admin" };
}

/**
 * Trigger `onDocumentUpdatedWithAuthContext` de `pre_pedidos`.
 * Confirmação do lojista só vale se o autor do evento for admin da mesma loja.
 */
export async function handlePrePedidoShippingExportUpdate({
  db, collectionLojas, storeId, orderId, before, after, createTimeMs, cutoverMs, fetchImpl, now,
  authType = null, authId = null, isStoreAdminUid = null,
}) {
  const detected = detectShippingExportTrigger(before, after);
  if (!detected) return { skipped: true, reason: "no_confirmation_transition" };
  const req = classifyShippingRequirement(after);
  if (!req.required) return { skipped: true, reason: req.reason };

  const skip = (reason) => {
    emitShippingExportLog({
      provider: req.provider, storeId, orderId, trigger: detected.trigger, status: "skipped", reason,
    });
    return { skipped: true, reason };
  };

  const cut = evaluateShippingCutover({ createTimeMs, cutoverMs });
  if (!cut.ok) return skip(cut.reason);

  if (detected.trigger === SHIPPING_EXPORT_TRIGGER.MERCHANT_CONFIRMED) {
    const auth = await authorizeMerchantConfirmation({ authType, authId, storeId, isStoreAdminUid });
    if (!auth.ok) return skip(auth.reason);
  }

  if (detected.trigger === SHIPPING_EXPORT_TRIGGER.PAYMENT_APPROVED) {
    const verified = await verifyPaymentApprovedMarker(db, { paymentId: detected.paymentId, storeId, orderId });
    if (!verified) return skip("payment_marker_not_verified");
  }

  return exportShippingOrder({
    db,
    collectionLojas,
    storeId,
    orderId,
    order: after,
    orderCreateTimeMs: createTimeMs,
    trigger: detected.trigger,
    fetchImpl,
    now,
  });
}

// ---------------------------------------------------------------------------
// Callables (lojista)
// ---------------------------------------------------------------------------

const SENDER_FIELDS = [
  "name", "document", "companyDocument", "stateRegister", "phone", "postalCode", "address",
  "number", "complement", "district", "city", "state", "shippingDocument", "personType",
];

const SENDER_SAVE_ERROR_BY_REASON = {
  person_type_invalid: {
    code: SHIPPING_EXPORT_ERROR.SENDER_PERSON_TYPE_INVALID,
    message: "Tipo do remetente inválido.",
  },
  cpf_required: { code: SHIPPING_EXPORT_ERROR.SENDER_CPF_REQUIRED, message: "Informe um CPF válido do remetente." },
  cnpj_required: { code: SHIPPING_EXPORT_ERROR.SENDER_CNPJ_REQUIRED, message: "Informe um CNPJ válido do remetente." },
};

/** Auditoria de envio (só Admin SDK; sem regra de leitura para o cliente). */
export const SHIPPING_AUDIT_COL = "shipping_audit";
export const DELIVERY_ADDRESS_FIELDS = ["street", "number", "complement", "district", "city", "state", "postalCode"];
const DELIVERY_ADDRESS_MAX_LENGTH = { street: 120, number: 20, complement: 60, district: 80, city: 80 };
const DELIVERY_ADDRESS_FIELD_MESSAGE = {
  street: "Informe o nome completo da rua.",
  number: "Informe o número.",
  district: "Informe o bairro.",
  city: "Informe a cidade.",
  state: "Informe a UF.",
  postalCode: "Informe um CEP válido com 8 dígitos.",
};

const cleanText = (v, max) => String(v ?? "")
  .replace(/[\u0000-\u001f\u007f]/g, " ")
  .replace(/\s+/g, " ")
  .trim()
  .slice(0, max);

/** Endereço enviado pelo lojista em "Corrigir endereço"; mesma regra interna da exportação. */
export function validateDeliveryAddressInput(raw) {
  const a = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const address = {
    street: cleanText(a.street, DELIVERY_ADDRESS_MAX_LENGTH.street),
    number: cleanText(a.number, DELIVERY_ADDRESS_MAX_LENGTH.number),
    complement: cleanText(a.complement, DELIVERY_ADDRESS_MAX_LENGTH.complement),
    district: cleanText(a.district, DELIVERY_ADDRESS_MAX_LENGTH.district),
    city: cleanText(a.city, DELIVERY_ADDRESS_MAX_LENGTH.city),
    state: cleanText(a.state, 2).toUpperCase(),
    postalCode: normalizeCep(a.postalCode),
  };
  const fields = [];
  if (meaningfulLength(address.street) < MASTERPALM_ADDRESS_MIN_LENGTH.address) fields.push("street");
  if (!address.number) fields.push("number");
  if (meaningfulLength(address.district) < MASTERPALM_ADDRESS_MIN_LENGTH.district) fields.push("district");
  if (meaningfulLength(address.city) < MASTERPALM_ADDRESS_MIN_LENGTH.city) fields.push("city");
  if (!Object.prototype.hasOwnProperty.call(CEP_RANGES_BY_UF, address.state)) fields.push("state");
  if (!isValidCep(address.postalCode)) fields.push("postalCode");
  if (fields.length === 0 && !cepMatchesUf(address.postalCode, address.state)) {
    return {
      ok: false,
      code: SHIPPING_EXPORT_ERROR.RECIPIENT_ADDRESS_INVALID,
      fields: ["postalCode", "state"],
      message: "O CEP não corresponde à UF informada.",
    };
  }
  if (fields.length > 0) {
    return {
      ok: false,
      code: SHIPPING_EXPORT_ERROR.RECIPIENT_ADDRESS_INVALID,
      fields,
      message: DELIVERY_ADDRESS_FIELD_MESSAGE[fields[0]],
    };
  }
  return { ok: true, address };
}

function maskTail(d) {
  return d.length >= 4 ? `••••${d.slice(-4)}` : d ? "••••" : "";
}

export function createShippingExportHandlers(deps) {
  const {
    db,
    collectionLojas,
    canManageStoreConfigServerSide,
    checkRateLimit,
    getCallableIdentifier,
    fetchWithTimeout,
    request,
    now = () => Date.now(),
    cutoverMs = null,
  } = deps;

  async function requireStoreAdmin(lojaId) {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "Faça login para continuar.");
    const id = str(lojaId);
    if (!id) throw new HttpsError("invalid-argument", "Informe a loja.");
    const allowed = await canManageStoreConfigServerSide({
      lojaId: id,
      uid,
      email: request.auth?.token?.email ?? "",
      emailVerified: request.auth?.token?.email_verified === true,
    });
    if (!allowed) {
      throw new HttpsError("permission-denied", "Sem permissão para configurar fretes desta loja.", {
        code: "PERMISSION_DENIED",
      });
    }
    return { uid, lojaId: id };
  }

  /**
   * Nova tentativa pelo lojista. Estado lido só do ledger (Admin SDK); `order.shipping` é ignorado.
   * Resultado incerto exige `resolution`: `not_in_cart` (conferiu e não está → reenvia) ou
   * `already_in_cart` (já está → marca exportado sem novo POST).
   */
  async function retryShippingExport() {
    const { lojaId, orderId, resolution: rawResolution } = request.data ?? {};
    const { uid, lojaId: storeId } = await requireStoreAdmin(lojaId);
    const oid = str(orderId);
    if (!oid || oid.includes("/")) throw new HttpsError("invalid-argument", "Informe o pedido.");
    const resolution = rawResolution == null ? null : str(rawResolution);
    if (resolution && !Object.values(SHIPPING_EXPORT_RESOLUTION).includes(resolution)) {
      throw new HttpsError("invalid-argument", "Ação inválida.");
    }
    await checkRateLimit("retryShippingExport", getCallableIdentifier(request));

    const storeRef = lojaRef(db, collectionLojas, storeId);
    const snap = await storeRef.collection("pre_pedidos").doc(oid).get();
    if (!snap.exists) throw new HttpsError("not-found", "Pedido não encontrado.");
    const order = snap.data() || {};
    const createTimeMs = typeof snap.createTime?.toMillis === "function" ? snap.createTime.toMillis() : NaN;
    const cut = evaluateShippingCutover({ createTimeMs, cutoverMs });
    if (!cut.ok) {
      throw new HttpsError("failed-precondition", "Este pedido não usa o envio automático.", {
        code: "SHIPPING_EXPORT_LEGACY_ORDER",
      });
    }
    const provider = resolveShippingProviderFromOrder(order);
    const ledgerSnap = provider
      ? await storeRef.collection(SHIPPING_PREORDER_COL).doc(shippingExportDocId(provider, oid)).get()
      : null;
    const ledger = ledgerSnap?.exists ? ledgerSnap.data() || {} : null;
    const nowMs = now();
    const uncertain = ledger ? isUncertainExportRecord(ledger, nowMs) : false;
    if (ledger?.status !== SHIPPING_EXPORT_STATUS.FAILED && !uncertain) {
      throw new HttpsError("failed-precondition", "Este frete não está aguardando nova tentativa.", {
        code: "SHIPPING_EXPORT_NOT_RETRYABLE",
      });
    }
    if (uncertain && !resolution) {
      throw new HttpsError(
        "failed-precondition",
        "Verifique o carrinho do provedor e informe se o envio já está lá antes de tentar novamente.",
        { code: "SHIPPING_EXPORT_RESOLUTION_REQUIRED" },
      );
    }
    if (!CONFIRMED_ORDER_STATUSES.has(normStatus(order.status))) {
      throw new HttpsError("failed-precondition", "O pedido ainda não está confirmado.", {
        code: "ORDER_NOT_CONFIRMED",
      });
    }
    const result = await exportShippingOrder({
      db,
      collectionLojas,
      storeId,
      orderId: oid,
      order,
      orderCreateTimeMs: createTimeMs,
      trigger: SHIPPING_EXPORT_TRIGGER.MERCHANT_RETRY,
      fetchImpl: fetchWithTimeout,
      now,
      resolution: uncertain ? resolution : null,
      actorUid: uid,
    });
    if (result.reason === "retry_data_unchanged") {
      const addressCorrectionRequired = result.addressCorrectionRequired === true;
      throw new HttpsError(
        "failed-precondition",
        addressCorrectionRequired ? SHIPPING_RETRY_DATA_UNCHANGED_MESSAGE : SHIPPING_RETRY_FIELDS_UNCHANGED_MESSAGE,
        { code: SHIPPING_EXPORT_ERROR.SHIPPING_RETRY_DATA_UNCHANGED, addressCorrectionRequired },
      );
    }
    return {
      ok: result.ok === true,
      status: result.status ?? null,
      reason: result.reason ?? null,
      errorCode: result.lastErrorCode ?? null,
      addressCorrectionRequired: result.addressCorrectionRequired === true,
    };
  }

  /**
   * Corrige o endereço de entrega de um pré-pedido cujo envio falhou ou nunca foi exportado.
   * Só admin/dono da loja do pedido. Não toca na cotação (`shipping_quotes`): com CEP diferente
   * do cotado o próximo envio falha com SHIPPING_QUOTE_DESTINATION_MISMATCH, sem POST.
   * Auditoria e logs só com hashes e nomes de campos.
   */
  async function updatePrePedidoDeliveryAddress() {
    const { lojaId, orderId, address } = request.data ?? {};
    const { uid, lojaId: storeId } = await requireStoreAdmin(lojaId);
    const oid = str(orderId);
    if (!oid || oid.includes("/")) throw new HttpsError("invalid-argument", "Informe o pedido.");
    await checkRateLimit("updatePrePedidoDeliveryAddress", getCallableIdentifier(request));

    const checked = validateDeliveryAddressInput(address);
    if (!checked.ok) {
      throw new HttpsError("invalid-argument", checked.message, {
        code: checked.code,
        fields: checked.fields,
      });
    }
    const next = checked.address;

    const storeRef = lojaRef(db, collectionLojas, storeId);
    const orderRef = storeRef.collection("pre_pedidos").doc(oid);
    const notAllowed = () => new HttpsError(
      "failed-precondition",
      "O endereço deste pedido não pode mais ser alterado.",
      { code: SHIPPING_EXPORT_ERROR.SHIPPING_ADDRESS_EDIT_NOT_ALLOWED },
    );

    const outcome = await db.runTransaction(async (tx) => {
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists) throw new HttpsError("not-found", "Pedido não encontrado.");
      const order = orderSnap.data() || {};
      const req = classifyShippingRequirement(order);
      if (!req.required) throw notAllowed();
      const exportRef = storeRef.collection(SHIPPING_PREORDER_COL).doc(shippingExportDocId(req.provider, oid));
      const legacyRef = storeRef.collection(SHIPPING_PREORDER_COL).doc(buildShippingPreOrderDocId(req.provider, oid));
      const exportSnap = await tx.get(exportRef);
      const legacySnap = await tx.get(legacyRef);
      if (legacySnap.exists || (order.shippingPreOrder && typeof order.shippingPreOrder === "object")) {
        throw notAllowed();
      }
      const ledger = exportSnap.exists ? exportSnap.data() || {} : null;
      if (ledger && (ledger.status !== SHIPPING_EXPORT_STATUS.FAILED || str(ledger.providerShipmentId))) {
        throw notAllowed();
      }

      const cur = order.cliente?.endereco && typeof order.cliente.endereco === "object" ? order.cliente.endereco : {};
      const current = {
        street: str(cur.rua ?? cur.logradouro),
        number: str(cur.numero),
        complement: str(cur.complemento),
        district: str(cur.bairro),
        city: str(cur.cidade),
        state: str(cur.estado ?? cur.uf).toUpperCase(),
        postalCode: normalizeCep(cur.cep),
      };
      const changedFields = DELIVERY_ADDRESS_FIELDS.filter((f) => current[f] !== next[f]);
      if (changedFields.length === 0) return { changedFields, orderBefore: order };

      const cepFmt = `${next.postalCode.slice(0, 5)}-${next.postalCode.slice(5)}`;
      const patch = {
        "cliente.endereco.rua": next.street,
        "cliente.endereco.numero": next.number,
        "cliente.endereco.complemento": next.complement,
        "cliente.endereco.bairro": next.district,
        "cliente.endereco.cidade": next.city,
        "cliente.endereco.estado": next.state,
        "cliente.endereco.cep": cepFmt,
      };
      if (typeof order.cliente?.enderecoFormatado === "string") {
        patch["cliente.enderecoFormatado"] = `CEP ${cepFmt} - ${next.street}, ${next.number} - ${next.district}, ${next.city}`
          + (next.complement ? ` (${next.complement})` : "");
      }
      if (ledger) patch["shipping.export.addressCorrectionRequired"] = false;
      tx.update(orderRef, patch);
      if (ledger) tx.set(exportRef, { addressCorrectionRequired: false }, { merge: true });
      tx.set(storeRef.collection(SHIPPING_AUDIT_COL).doc(), {
        event: "delivery_address_edited",
        orderHash: shortHash(oid),
        storeHash: shortHash(storeId),
        actorHash: shortHash(uid),
        changedFields,
        at: FieldValue.serverTimestamp(),
      });
      return {
        changedFields,
        orderBefore: order,
        orderAfter: {
          ...order,
          cliente: {
            ...(order.cliente ?? {}),
            endereco: {
              ...cur,
              rua: next.street,
              numero: next.number,
              complemento: next.complement,
              bairro: next.district,
              cidade: next.city,
              estado: next.state,
              cep: cepFmt,
            },
          },
        },
      };
    });

    if (outcome.changedFields.length > 0) {
      console.log(JSON.stringify({
        event: "DELIVERY_ADDRESS_EDITED",
        orderHash: shortHash(oid),
        storeHash: shortHash(storeId),
        actorHash: shortHash(uid),
        changedFields: outcome.changedFields,
      }));
    }
    const orderForQuote = outcome.orderAfter ?? outcome.orderBefore;
    const provider = resolveShippingProviderFromOrder(orderForQuote);
    const snap = await orderRef.get();
    const createTimeMs = typeof snap.createTime?.toMillis === "function" ? snap.createTime.toMillis() : NaN;
    const quote = await loadCanonicalShippingQuote({
      db, collectionLojas, storeId, provider, order: orderForQuote, orderCreateTimeMs: createTimeMs, nowMs: now(),
    });
    return {
      ok: true,
      changedFields: outcome.changedFields,
      quoteValid: quote.ok === true,
      quoteErrorCode: quote.ok ? null : quote.code,
    };
  }

  async function shippingGetAutomationConfig() {
    const { lojaId } = request.data ?? {};
    const { lojaId: storeId } = await requireStoreAdmin(lojaId);
    await checkRateLimit("shippingGetAutomationConfig", getCallableIdentifier(request));
    const snap = await lojaRef(db, collectionLojas, storeId).collection("config").doc(FRETES_SECRETS_DOC).get();
    const data = snap.exists ? snap.data() || {} : {};
    const s = data.sender && typeof data.sender === "object" ? data.sender : {};
    const identity = resolveSenderIdentity(s).type;
    return {
      flags: {
        melhorEnvio: data.automation?.shippingAutoExportMelhorEnvio === true,
        superFrete: data.automation?.shippingAutoExportSuperFrete === true,
      },
      superFreteExportContractVerified: SUPERFRETE_MASTERPALM_EXPORT_CONTRACT_VERIFIED,
      sender: {
        name: str(s.name),
        documentMasked: maskTail(digits(s.document)),
        companyDocumentMasked: maskTail(normalizeCnpj(s.companyDocument)),
        stateRegister: str(s.stateRegister),
        phone: str(s.phone),
        postalCode: str(s.postalCode),
        address: str(s.address),
        number: str(s.number),
        complement: str(s.complement),
        district: str(s.district),
        city: str(s.city),
        state: str(s.state),
        shippingDocument: str(s.shippingDocument) || "declaracao_conteudo",
        personType: SENDER_PERSON_TYPES.has(s.personType) ? s.personType : null,
      },
      senderIdentity: identity,
      senderComplete: validateSender(s).ok
        && (identity === SENDER_IDENTITY.PF || identity === SENDER_IDENTITY.PJ),
    };
  }

  async function shippingSaveAutomationConfig() {
    const { lojaId, sender, flags } = request.data ?? {};
    const { uid, lojaId: storeId } = await requireStoreAdmin(lojaId);
    await checkRateLimit("shippingSaveAutomationConfig", getCallableIdentifier(request));
    if (flags && typeof flags === "object" && flags.superFrete === true
      && !SUPERFRETE_MASTERPALM_EXPORT_CONTRACT_VERIFIED) {
      throw new HttpsError(
        "failed-precondition",
        "Exportação automática para a SuperFrete ainda em homologação.",
        { code: SHIPPING_EXPORT_ERROR.PROVIDER_EXPORT_CONTRACT_NOT_VERIFIED },
      );
    }
    const secretsRef = lojaRef(db, collectionLojas, storeId).collection("config").doc(FRETES_SECRETS_DOC);

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(secretsRef);
      const current = snap.exists ? snap.data() || {} : {};
      const patch = { updatedAt: FieldValue.serverTimestamp() };
      if (sender && typeof sender === "object") {
        const prev = current.sender && typeof current.sender === "object" ? current.sender : {};
        const next = { ...prev };
        for (const k of SENDER_FIELDS) {
          if (!(k in sender)) continue;
          if (k === "personType") {
            if (typeof sender.personType !== "string" || !SENDER_PERSON_TYPES.has(sender.personType)) {
              const err = SENDER_SAVE_ERROR_BY_REASON.person_type_invalid;
              throw new HttpsError("invalid-argument", err.message, { code: err.code });
            }
            next.personType = sender.personType;
            continue;
          }
          const v = str(sender[k]).slice(0, 120);
          if ((k === "document" || k === "companyDocument") && v.includes("•")) continue;
          next[k] = v;
        }
        const checked = validateSender(next);
        if (!checked.ok) {
          const err = SENDER_SAVE_ERROR_BY_REASON[checked.reason];
          throw new HttpsError("invalid-argument", err?.message ?? "Dados do remetente incompletos.", {
            code: err?.code ?? SHIPPING_EXPORT_ERROR.SENDER_DATA_REQUIRED,
          });
        }
        patch.sender = { ...checked.sender, updatedAt: FieldValue.serverTimestamp(), updatedByUid: uid };
      }
      if (flags && typeof flags === "object") {
        const automation = { ...(current.automation ?? {}) };
        if (typeof flags.melhorEnvio === "boolean") automation.shippingAutoExportMelhorEnvio = flags.melhorEnvio;
        if (flags.superFrete === false) automation.shippingAutoExportSuperFrete = false;
        patch.automation = { ...automation, updatedAt: FieldValue.serverTimestamp(), updatedByUid: uid };
      }
      tx.set(secretsRef, patch, { merge: true });
    });
    return { ok: true };
  }

  return {
    retryShippingExport,
    updatePrePedidoDeliveryAddress,
    shippingGetAutomationConfig,
    shippingSaveAutomationConfig,
  };
}
