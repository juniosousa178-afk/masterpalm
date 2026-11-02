/**
 * Metadados de prévia (Open Graph / Twitter) para `/loja/**` (Hosting → catalogSocialMeta).
 *
 * Devolve o shell Flutter (`index.html` publicado no mesmo site) com apenas o bloco entre
 * SOCIAL_META_START/END substituído. Todo o resto do HTML segue byte a byte.
 *
 * Paridade com a vitrine (Flutter):
 * - loja: StoreResolverUnified._resolvePublicCatalog (gates, redirectTo, lowercase, slug);
 * - produto: where(ativo==true).limit(1000) + _processDocsToProducts
 *   (catalogoWebDocPublicado, exibir/ocultar/catalog_ativo, processStockFromFirestoreMap);
 * - deep link: `prod` (depois `produto`) por id ou slug exato; sem match → prévia da loja;
 * - nome/logo: catalogHeaderStoreNameFromCfg / parseMedia (ordem mobile).
 *
 * Só campos públicos da vitrine são lidos (field mask) e escritos no HTML (escapados).
 */

export const SOCIAL_META_START = "<!-- mp-social-meta:start -->";
export const SOCIAL_META_END = "<!-- mp-social-meta:end -->";

export const PLATFORM_PUBLIC_ORIGIN = "https://app.mastepalm.com.br";
export const NEUTRAL_IMAGE_URL = `${PLATFORM_PUBLIC_ORIGIN}/icons/Icon-512.png`;
export const DEFAULT_SHELL_ORIGIN = "https://masterpalm-58c46.web.app";

const MASTEPALM_SHELL_ORIGIN = "https://mastepalm.web.app";

/** Hosts da plataforma (já normalizados) → origem de onde ler o shell publicado. */
const PLATFORM_HOSTS = new Map([
  ["app.mastepalm.com.br", DEFAULT_SHELL_ORIGIN],
  ["app.masterpalm.com.br", DEFAULT_SHELL_ORIGIN],
  ["gestao.mastepalm.com.br", DEFAULT_SHELL_ORIGIN],
  ["masterpalm-58c46.web.app", DEFAULT_SHELL_ORIGIN],
  ["masterpalm-58c46.firebaseapp.com", DEFAULT_SHELL_ORIGIN],
  ["mastepalm.web.app", MASTEPALM_SHELL_ORIGIN],
  ["mastepalm.firebaseapp.com", MASTEPALM_SHELL_ORIGIN],
]);

/** Canais de pré-visualização do Hosting destes dois sites. */
const PREVIEW_HOST_RE = /^(?:masterpalm-58c46|mastepalm)--[a-z0-9-]{1,90}\.web\.app$/;

const STORAGE_BUCKETS = new Set([
  "masterpalm-58c46.appspot.com",
  "masterpalm-58c46.firebasestorage.app",
]);

const IMAGE_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);

/** Parâmetros de navegação preservados no og:url/canonical; o resto (v, t, tid, utm_*, cart…) sai. */
const KEPT_QUERY_PARAMS = [
  "ref",
  "vendedor",
  "seller",
  "indicacao",
  "cat",
  "sub",
  "tam",
  "cor",
  "xv",
  "ord",
  "pmin",
  "pmax",
  "q",
  "page",
];

const TITLE_MAX = 90;
const DESCRIPTION_MAX = 200;
const PROD_QUERY_MAX = 160;
const STORE_SEGMENT_MAX = 200;
const STOREFRONT_PRODUCT_LIMIT = 1000;
const MAX_STORE_HOPS = 4;
const SHELL_MAX_BYTES = 1024 * 1024;

export const LOJA_FIELDS = ["published", "ativo", "catalogoAtivo", "status", "redirectTo"];
export const DOMAIN_FIELDS = ["status", "verified", "lojaId"];
export const CONFIG_FIELDS = [
  "nome",
  "nomeLoja",
  "nome_loja",
  "name",
  "media.mobile.logoUrl",
  "media.mobile.logo",
  "media.desktop.logoUrl",
  "media.desktop.logo",
  "logoMobileUrl",
  "logoDesktopUrl",
  "logo_mobile",
  "logo_desktop",
  "logoUrl",
  "logo",
  "sobreLojaCatalogo.subtitulo",
  "sobreLojaCatalogo.introducao",
  "sobreLojaCatalogo.texto",
];
export const PRODUCT_FIELDS = [
  "ativo",
  "publicadoNoCatalogo",
  "publicarNoCatalogo",
  "publicar",
  "exibir_no_catalogo",
  "ocultar_catalogo",
  "catalog_ativo",
  "estoque_atual",
  "estoque",
  "estoqueAtual",
  "qtdEstoque",
  "qtd_estoque",
  "estoque_disponivel",
  "quantidade",
  "estoquePorTamanho",
  "estoquePorCor",
  "variacoes",
  "nome",
  "name",
  "descricao_curta",
  "descricao",
  "imagem_principal",
  "imageUrl",
  "imagens",
  "slug",
  "preco",
  "preco_venda",
  "price",
  "precoFinal",
  "precoPorTamanho",
  "priceMin",
  "priceMax",
  "emPromocao",
  "dataInicioPromo",
  "dataFimPromo",
  "percentualPromo",
  "valorPromo",
  "itensCombo",
  "precoComboCalcularPelaSoma",
  "precoComboUsarSomaItens",
];

// ---------------------------------------------------------------------------
// Texto / HTML
// ---------------------------------------------------------------------------

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Uma linha, sem controles, truncada por code point. */
export function cleanText(value, max) {
  if (value == null) return "";
  const flat = String(value)
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(flat);
  if (chars.length <= max) return flat;
  return `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

function scalarText(v) {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return "";
}

// ---------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------

/** Igual normalizeCatalogDomainHost (Dart) + charset de hostname. */
export function normalizeHost(raw) {
  let h = String(raw || "").split(",")[0].trim().toLowerCase();
  if (!h) return "";
  if (h.startsWith("www.")) h = h.slice(4);
  if (h.startsWith("[")) return "";
  const colon = h.lastIndexOf(":");
  if (colon > 0 && /^\d+$/.test(h.slice(colon + 1))) h = h.slice(0, colon);
  while (h.endsWith(".")) h = h.slice(0, -1);
  if (h.length > 253 || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(h) || h.includes("..")) {
    return "";
  }
  return h;
}

export function requestHost(req) {
  const headers = (req && req.headers) || {};
  return headers["x-fh-requested-host"] || headers["x-forwarded-host"] || headers.host || "";
}

/**
 * Só no emulador: localhost/127.0.0.1 contam como plataforma e todo shell vem do Hosting local.
 * @returns {{shellOrigin: string, hosts: Set<string>}|undefined}
 */
export function emulatorConfigFromEnv(env) {
  if (!env || env.FUNCTIONS_EMULATOR !== "true") return undefined;
  const origin = String(env.CATALOG_SOCIAL_META_EMULATOR_SHELL_ORIGIN || "").trim();
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost):\d{2,5}$/.test(origin)) return undefined;
  return {shellOrigin: origin, hosts: new Set(["localhost", "127.0.0.1"])};
}

/**
 * @returns {{kind: "platform"|"preview"|"candidate"|"invalid", shellOrigin: string}}
 */
export function classifyHost(host, {emulator} = {}) {
  const info = classifyProductionHost(host);
  if (!emulator) return info;
  const kind = emulator.hosts.has(host) ? "platform" : info.kind;
  return {kind, shellOrigin: emulator.shellOrigin};
}

function classifyProductionHost(host) {
  if (!host) return {kind: "invalid", shellOrigin: DEFAULT_SHELL_ORIGIN};
  const platform = PLATFORM_HOSTS.get(host);
  if (platform) return {kind: "platform", shellOrigin: platform};
  if (PREVIEW_HOST_RE.test(host)) return {kind: "preview", shellOrigin: `https://${host}`};
  return {kind: "candidate", shellOrigin: DEFAULT_SHELL_ORIGIN};
}

// ---------------------------------------------------------------------------
// Pedido
// ---------------------------------------------------------------------------

function sanitizeProdQuery(raw) {
  if (raw == null) return null;
  const t = String(raw).trim();
  if (!t || t.length > PROD_QUERY_MAX) return null;
  return t;
}

function lastParam(params, key) {
  const all = params.getAll(key);
  return all.length ? all[all.length - 1] : null;
}

/**
 * `/loja/{segmento}[/...]` + query. Segmento decodificado como `Uri.pathSegments[1]` (Dart).
 * @returns {{storeSegment: string, productTarget: string|null, keptParams: Array<[string,string]>}|null}
 */
export function parseCatalogRequest(rawUrl) {
  const raw = String(rawUrl || "/");
  let url;
  try {
    url = new URL(`http://local.invalid${raw.startsWith("/") ? "" : "/"}${raw}`);
  } catch (_) {
    return null;
  }
  const segments = url.pathname.split("/").slice(1);
  if (segments.length < 2 || segments[0] !== "loja") return null;
  if (segments.length > 2 && segments[segments.length - 1].includes(".")) return null;
  let storeSegment;
  try {
    storeSegment = decodeURIComponent(segments[1]).trim();
  } catch (_) {
    return null;
  }
  if (!storeSegment || storeSegment.length > STORE_SEGMENT_MAX) return null;

  const params = url.searchParams;
  const productTarget =
    sanitizeProdQuery(lastParam(params, "prod")) ?? sanitizeProdQuery(lastParam(params, "produto"));

  const keptParams = [];
  for (const key of KEPT_QUERY_PARAMS) {
    const v = lastParam(params, key);
    if (v == null) continue;
    const t = v.trim();
    if (!t || t.length > 200) continue;
    keptParams.push([key, t]);
  }
  return {storeSegment, productTarget, keptParams};
}

export function buildCanonicalUrl(host, storeSegment, keptParams, productParam) {
  const qs = new URLSearchParams();
  if (productParam) qs.append("prod", productParam);
  for (const [k, v] of keptParams) qs.append(k, v);
  const q = qs.toString();
  return `https://${host}/loja/${encodeURIComponent(storeSegment)}${q ? `?${q}` : ""}`;
}

// ---------------------------------------------------------------------------
// Firestore ids
// ---------------------------------------------------------------------------

export function isValidDocId(id) {
  if (typeof id !== "string" || !id) return false;
  if (id === "." || id === ".." || id.includes("/")) return false;
  if (/^__.*__$/.test(id)) return false;
  return Buffer.byteLength(id, "utf8") <= 1500;
}

// ---------------------------------------------------------------------------
// Regras da vitrine (porta de catalog_estoque_helper.dart / produto_variacao_extra.dart)
// ---------------------------------------------------------------------------

function isPlainMap(v) {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** `num.toInt()` do Dart: trunca; NaN/Infinity lança (o produto é descartado na vitrine). */
function dartToInt(n) {
  if (!Number.isFinite(n)) throw new RangeError("non-finite number");
  return Math.trunc(n);
}

/** `int.tryParse` (decimal com sinal ou hex 0x). */
function dartTryParseInt(s) {
  const t = s.trim();
  if (/^[+-]?\d+$/.test(t)) return Number.parseInt(t, 10);
  const hex = /^([+-]?)0[xX]([0-9a-fA-F]+)$/.exec(t);
  if (hex) {
    const v = Number.parseInt(hex[2], 16);
    return hex[1] === "-" ? -v : v;
  }
  return null;
}

/** CatalogEstoqueHelper.parseQtd / ProdutoVariacaoExtra._asInt */
export function parseQtd(v) {
  if (v == null) return 0;
  if (typeof v === "number") return dartToInt(v);
  if (typeof v === "string") return dartTryParseInt(v) ?? 0;
  return 0;
}

/** ProdutoVariacaoExtra.somarCelula */
export function somarCelula(cell) {
  if (cell == null) return 0;
  if (typeof cell === "number") return dartToInt(cell);
  if (isPlainMap(cell)) {
    let s = 0;
    for (const [k, v] of Object.entries(cell)) {
      if (k.trim() === "__custoUnitario") continue;
      s += parseQtd(v);
    }
    return s;
  }
  return parseQtd(cell);
}

const FALLBACK_STOCK_KEYS = [
  "estoque_atual",
  "estoque",
  "estoqueAtual",
  "qtdEstoque",
  "qtd_estoque",
  "estoque_disponivel",
];

export function readFallbackNumericStock(m) {
  for (const key of FALLBACK_STOCK_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(m, key)) continue;
    const raw = m[key];
    if (raw == null) continue;
    return parseQtd(raw);
  }
  return parseQtd(m.quantidade);
}

/** `incluirNoCatalogo` de processStockFromFirestoreMap. */
export function storefrontHasStock(m) {
  const estoqueBase = readFallbackNumericStock(m);

  let somaTam = 0;
  if (isPlainMap(m.estoquePorTamanho)) {
    for (const v of Object.values(m.estoquePorTamanho)) {
      const q = parseQtd(v);
      if (q > 0) somaTam += q;
    }
  }

  let somaCorOnly = 0;
  if (isPlainMap(m.estoquePorCor)) {
    for (const v of Object.values(m.estoquePorCor)) {
      const q = parseQtd(v);
      if (q > 0) somaCorOnly += q;
    }
  }

  let somaVar = 0;
  if (isPlainMap(m.variacoes)) {
    for (const cores of Object.values(m.variacoes)) {
      if (!isPlainMap(cores)) continue;
      for (const v of Object.values(cores)) somaVar += somarCelula(v);
    }
  }

  // extraRootCor > 0 implica somaCorOnly > 0, por isso não muda o resultado.
  return somaVar > 0 || somaTam > 0 || somaCorOnly > 0 || estoqueBase > 0;
}

/** Documento de `lojas/{id}/produtos` aparece na vitrine pública? */
export function isProductPublicInStorefront(m) {
  if (!isPlainMap(m) || Object.keys(m).length === 0) return false;
  if (m.ativo !== true) return false;
  try {
    const pub = m.publicadoNoCatalogo ?? m.publicarNoCatalogo ?? m.publicar;
    if (pub === false) return false;
    if (m.exibir_no_catalogo === false || m.ocultar_catalogo === true || m.catalog_ativo === false) {
      return false;
    }
    return storefrontHasStock(m);
  } catch (_) {
    return false;
  }
}

/** Gate de `lojas/{id}` igual ao resolver público + regra de leitura das Rules. */
export function storeDocBlocksPublic(d) {
  const data = isPlainMap(d) ? d : {};
  const publishedBlocks =
    Object.prototype.hasOwnProperty.call(data, "published") && data.published === false;
  const status = String(data.status ?? "").toLowerCase();
  return (
    publishedBlocks ||
    data.ativo === false ||
    data.catalogoAtivo === false ||
    status === "inativo" ||
    status === "inactive"
  );
}

/** catalog_domains legível pelo cliente: Rules exigem status=='active' && verified==true. */
export function domainDocLojaId(d) {
  if (!isPlainMap(d)) return null;
  if (d.status !== "active" || d.verified !== true) return null;
  const id = typeof d.lojaId === "string" ? d.lojaId.trim() : "";
  return id || null;
}

// ---------------------------------------------------------------------------
// Identidade pública da loja / produto
// ---------------------------------------------------------------------------

export function pickStoreName(cfg) {
  const c = isPlainMap(cfg) ? cfg : {};
  for (const k of ["nome", "nomeLoja", "nome_loja", "name"]) {
    const s = scalarText(c[k]).trim();
    if (!s) continue;
    if (s.toLowerCase().replace(/\s+/g, " ") === "minha loja") continue;
    return s;
  }
  return null;
}

/** Ordem de parseMedia(cfg, isWide: false). */
export function pickStoreLogo(cfg) {
  const c = isPlainMap(cfg) ? cfg : {};
  const media = isPlainMap(c.media) ? c.media : {};
  const mobile = isPlainMap(media.mobile) ? media.mobile : {};
  const desktop = isPlainMap(media.desktop) ? media.desktop : {};
  const candidates = [
    mobile.logoUrl,
    mobile.logo,
    c.logoMobileUrl,
    c.logoDesktopUrl,
    c.logo_mobile,
    c.logo_desktop,
    c.logoUrl,
    c.logo,
    desktop.logoUrl,
    desktop.logo,
  ];
  for (const v of candidates) {
    const s = scalarText(v).trim();
    if (s) return s;
  }
  return null;
}

export function pickStoreDescription(cfg) {
  const c = isPlainMap(cfg) ? cfg : {};
  const sobre = isPlainMap(c.sobreLojaCatalogo) ? c.sobreLojaCatalogo : {};
  for (const v of [sobre.subtitulo, sobre.introducao ?? sobre.texto]) {
    const s = scalarText(v).trim();
    if (s) return s;
  }
  return null;
}

export function pickProductName(m) {
  const s = scalarText(m.nome ?? m.name).trim();
  return s || "Produto sem nome";
}

export function pickProductDescription(m) {
  return scalarText(m.descricao_curta ?? m.descricao).trim() || null;
}

/** Mesma escolha de `principal` em _processDocsToProducts. */
export function pickProductImage(m) {
  let principal = scalarText(m.imagem_principal ?? m.imageUrl);
  if (!principal && Array.isArray(m.imagens) && m.imagens.length > 0) {
    principal = scalarText(m.imagens[0]);
  }
  return principal.trim() || null;
}

// ---------------------------------------------------------------------------
// Preço público (porta de _processDocsToProducts + _aplicarPrecoComboFromSoma + card/detalhe)
// ---------------------------------------------------------------------------

/** `double.tryParse` (Dart) só para decimais finitos; o resto conta como não numérico. */
function dartTryParseDouble(s) {
  const t = String(s).trim();
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(t) ? Number(t) : null;
}

/** `(v is num) ? v.toDouble() : double.tryParse('$v')` */
function numOrParse(v) {
  if (typeof v === "number") return v;
  if (typeof v === "string") return dartTryParseDouble(v);
  return null;
}

function isTimestampLike(v) {
  return v != null && typeof v === "object" && typeof v.toMillis === "function";
}

/** Igual a `_fmt2` da vitrine: duas casas, vírgula decimal, sem separador de milhar. */
export function formatStorefrontPrice(v) {
  return `R$ ${v.toFixed(2).replace(".", ",")}`;
}

function displayablePrice(v) {
  return Number.isFinite(v) && v > 0 && v.toFixed(2) !== "0.00";
}

/**
 * Texto de preço que o card/detalhe da vitrine mostram para o documento, ou `none` com o motivo
 * quando não há preço público válido ou a vitrine pode mostrar valores diferentes do anunciado.
 * @returns {{text: string, kind: "single"|"range"} | {text: null, kind: "none", reason: string}}
 */
export function resolveStorefrontPrice(m, nowMs) {
  const none = (reason) => ({text: null, kind: "none", reason});
  if (!isPlainMap(m)) return none("no_data");

  const precoRaw = m.preco ?? m.preco_venda ?? m.price ?? m.precoFinal;
  const preco = numOrParse(precoRaw) ?? 0;

  let priceMin = preco;
  let priceMax = preco;
  const tamanhoPrecos = [];
  if (isPlainMap(m.precoPorTamanho)) {
    for (const v of Object.values(m.precoPorTamanho)) {
      const d = numOrParse(v);
      if (d != null && d > 0) tamanhoPrecos.push(d);
    }
    if (tamanhoPrecos.length) {
      priceMin = Math.min(...tamanhoPrecos);
      priceMax = Math.max(...tamanhoPrecos);
    }
  }
  if (m.priceMin != null || m.priceMax != null) {
    const pm = numOrParse(m.priceMin);
    const pM = numOrParse(m.priceMax);
    if (pm != null && pM != null && pm > 0 && pM > 0 && tamanhoPrecos.length === 0) {
      priceMin = Math.min(pm, pM);
      priceMax = Math.max(pm, pM);
    }
  }

  const emPromocao = m.emPromocao === true;
  let precoExibido = preco;
  let minExibido = priceMin;
  let maxExibido = priceMax;
  let promoAplicada = false;
  if (emPromocao) {
    let ativa = true;
    if (isTimestampLike(m.dataInicioPromo) && nowMs < m.dataInicioPromo.toMillis()) ativa = false;
    if (isTimestampLike(m.dataFimPromo) && nowMs > m.dataFimPromo.toMillis()) ativa = false;
    if (ativa) {
      const pct = typeof m.percentualPromo === "number" ? m.percentualPromo : 0;
      const valor = typeof m.valorPromo === "number" ? m.valorPromo : 0;
      if (pct > 0) {
        precoExibido = Math.max(0, preco - preco * (pct / 100));
        minExibido = Math.max(0, priceMin - priceMin * (pct / 100));
        maxExibido = Math.max(0, priceMax - priceMax * (pct / 100));
        promoAplicada = true;
      } else if (valor > 0) {
        precoExibido = Math.max(0, preco - valor);
        minExibido = Math.max(0, priceMin - valor);
        maxExibido = Math.max(0, priceMax - valor);
        promoAplicada = true;
      }
    }
  }

  // _aplicarPrecoComboFromSoma: sem preço próprio (ou soma forçada) a vitrine usa a soma dos itens.
  const itensComboValidos = Array.isArray(m.itensCombo)
    ? m.itensCombo.filter((e) => isPlainMap(e) && scalarOrStringify(e.nome ?? e.name).trim() !== "")
    : [];
  if (itensComboValidos.length) {
    const forcarSoma = m.precoComboCalcularPelaSoma === true || m.precoComboUsarSomaItens === true;
    const baseEstoque = preco > 0.009 ? preco : precoExibido;
    if (forcarSoma || !(baseEstoque > 0.009)) return none("combo_sum");
  }

  const faixa = Math.abs(minExibido - maxExibido) > 0.001;
  if (tamanhoPrecos.length) {
    // A escolha do tamanho usa precoPorTamanho sem promoção; o anúncio poderia divergir.
    if (promoAplicada) return none("size_price_with_promo");
    if (!faixa && tamanhoPrecos.some((v) => Math.abs(v - preco) > 0.001)) return none("size_price_mismatch");
  }

  if (faixa) {
    if (!displayablePrice(minExibido) || !displayablePrice(maxExibido)) return none("invalid");
    return {text: `${formatStorefrontPrice(minExibido)} a ${formatStorefrontPrice(maxExibido)}`, kind: "range"};
  }
  if (!displayablePrice(precoExibido)) return none("invalid");
  return {text: formatStorefrontPrice(precoExibido), kind: "single"};
}

/** `(x ?? '').toString()` do Dart para nomes de itens do combo. */
function scalarOrStringify(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "x";
}

/** Só download URLs do Firebase Storage do projeto (sem proxy de URL arbitrária). */
export function isAllowedImageUrl(raw) {
  if (typeof raw !== "string" || raw.length > 2048) return false;
  let u;
  try {
    u = new URL(raw);
  } catch (_) {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  if (u.hostname === "firebasestorage.googleapis.com") {
    const m = /^\/v0\/b\/([^/]+)\/o\/[^/]+$/.exec(u.pathname);
    return Boolean(m && STORAGE_BUCKETS.has(decodeURIComponent(m[1])));
  }
  if (u.hostname === "storage.googleapis.com") {
    const bucket = u.pathname.split("/")[1] || "";
    return STORAGE_BUCKETS.has(bucket);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Bloco de metadados
// ---------------------------------------------------------------------------

/**
 * @param {{title: string, description: string, url: string, siteName: string,
 *   image: string, type: "website"|"product", largeImage: boolean}} meta
 */
export function buildMetaBlock(meta) {
  const t = escapeHtml(meta.title);
  const d = escapeHtml(meta.description);
  const u = escapeHtml(meta.url);
  const img = escapeHtml(meta.image);
  const lines = [
    SOCIAL_META_START,
    `  <title>${t}</title>`,
    `  <meta name="description" content="${d}">`,
    `  <link rel="canonical" href="${u}">`,
    `  <meta property="og:type" content="${meta.type === "product" ? "product" : "website"}">`,
    `  <meta property="og:locale" content="pt_BR">`,
    `  <meta property="og:url" content="${u}">`,
    `  <meta property="og:site_name" content="${escapeHtml(meta.siteName)}">`,
    `  <meta property="og:title" content="${t}">`,
    `  <meta property="og:description" content="${d}">`,
    `  <meta property="og:image" content="${img}">`,
    `  <meta property="og:image:alt" content="${t}">`,
    `  <meta name="twitter:card" content="${meta.largeImage ? "summary_large_image" : "summary"}">`,
    `  <meta name="twitter:title" content="${t}">`,
    `  <meta name="twitter:description" content="${d}">`,
    `  <meta name="twitter:image" content="${img}">`,
    `  ${SOCIAL_META_END}`,
  ];
  return lines.join("\n");
}

/** Substitui só o bloco marcado; sem par único de marcadores devolve null. */
export function injectMetaBlock(shell, block) {
  if (typeof shell !== "string") return null;
  const start = shell.indexOf(SOCIAL_META_START);
  const end = shell.indexOf(SOCIAL_META_END);
  if (start < 0 || end < start) return null;
  if (shell.indexOf(SOCIAL_META_START, start + 1) >= 0) return null;
  if (shell.indexOf(SOCIAL_META_END, end + 1) >= 0) return null;
  return shell.slice(0, start) + block + shell.slice(end + SOCIAL_META_END.length);
}

export function shellHasMarkers(shell) {
  return injectMetaBlock(shell, "") !== null;
}

// ---------------------------------------------------------------------------
// Repositório Firestore (só leituras com field mask)
// ---------------------------------------------------------------------------

/**
 * @param {import("firebase-admin/firestore").Firestore} db
 * @param {typeof import("firebase-admin/firestore").FieldPath} FieldPath
 */
export function createFirestoreCatalogRepo(db, FieldPath) {
  const masked = (fields) => fields.map((f) => new FieldPath(...f.split(".")));
  const getMasked = async (ref, fields) => {
    const [snap] = await db.getAll(ref, {fieldMask: masked(fields)});
    return snap && snap.exists ? snap.data() || {} : null;
  };
  const produtos = (lojaId) => db.collection("lojas").doc(lojaId).collection("produtos");
  return {
    getLoja: (id) => getMasked(db.collection("lojas").doc(id), LOJA_FIELDS),
    async findLojaIdBySlug(slug) {
      const q = await db.collection("lojas").where("slug", "==", slug).select().limit(1).get();
      return q.empty ? null : q.docs[0].id;
    },
    getDomain: (docId) => getMasked(db.collection("catalog_domains").doc(docId), DOMAIN_FIELDS),
    getConfig: (lojaId) =>
      getMasked(db.collection("lojas").doc(lojaId).collection("config").doc("config"), CONFIG_FIELDS),
    async getProduto(lojaId, id) {
      const data = await getMasked(produtos(lojaId).doc(id), PRODUCT_FIELDS);
      return data ? {id, data} : null;
    },
    async findProdutosBySlug(lojaId, slug) {
      const q = await produtos(lojaId)
        .where("slug", "==", slug)
        .where("ativo", "==", true)
        .select(...PRODUCT_FIELDS)
        .limit(10)
        .get();
      return q.docs.map((d) => ({id: d.id, data: d.data() || {}}));
    },
    async countAtivosBefore(lojaId, id) {
      const agg = await produtos(lojaId)
        .where("ativo", "==", true)
        .orderBy(FieldPath.documentId())
        .endBefore(id)
        .count()
        .get();
      return agg.data().count;
    },
  };
}

// ---------------------------------------------------------------------------
// Resolução
// ---------------------------------------------------------------------------

/** Id canónico da loja pública ou null (inexistente, bloqueada, ciclo). */
export async function resolvePublicStoreId(repo, rawId) {
  let id = String(rawId || "").trim();
  const seen = new Set();
  for (let hop = 0; hop < MAX_STORE_HOPS; hop++) {
    if (!isValidDocId(id) || seen.has(id)) return null;
    seen.add(id);
    const loja = await repo.getLoja(id);
    if (loja) {
      if (storeDocBlocksPublic(loja)) return null;
      const redirectTo = scalarText(loja.redirectTo).trim();
      if (redirectTo && redirectTo !== id) {
        id = redirectTo;
        continue;
      }
      return id;
    }
    const lower = id.toLowerCase();
    if (lower !== id && isValidDocId(lower) && (await repo.getLoja(lower))) {
      id = lower;
      continue;
    }
    const bySlug = await repo.findLojaIdBySlug(lower.trim());
    if (bySlug) {
      id = bySlug;
      continue;
    }
    return null;
  }
  return null;
}

/** lojaId do domínio próprio ativo e verificado (host e `catalogo.`+host, como o Flutter). */
export async function resolveCustomDomainLojaId(repo, host) {
  const ids = [host];
  if (!host.startsWith("catalogo.")) ids.push(`catalogo.${host}`);
  for (const docId of ids) {
    if (!isValidDocId(docId)) continue;
    const lojaId = domainDocLojaId(await repo.getDomain(docId));
    if (lojaId) return lojaId;
  }
  return null;
}

/** Produto visível na vitrine desta loja, por id ou slug exato; senão null. */
export async function resolveVisibleProduct(repo, lojaId, target) {
  const candidates = new Map();
  if (isValidDocId(target)) {
    const byId = await repo.getProduto(lojaId, target);
    if (byId) candidates.set(byId.id, byId);
  }
  for (const p of await repo.findProdutosBySlug(lojaId, target)) candidates.set(p.id, p);

  const visible = [...candidates.values()]
    .filter((p) => isProductPublicInStorefront(p.data))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const p of visible) {
    const before = await repo.countAtivosBefore(lojaId, p.id);
    if (before < STOREFRONT_PRODUCT_LIMIT) return p;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout:${label}`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

class TtlCache {
  constructor(max) {
    this.max = max;
    this.map = new Map();
  }
  get(key, now) {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.exp <= now) {
      this.map.delete(key);
      return undefined;
    }
    return e.value;
  }
  set(key, value, ttlMs, now) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    this.map.set(key, {value, exp: now + ttlMs});
  }
}

const CACHE_RESOLVED = "public, max-age=300, s-maxage=300";
const CACHE_GENERIC = "public, max-age=300, s-maxage=300";
const CACHE_DEGRADED = "public, max-age=30, s-maxage=30";
/** Imagem publicada sem verificação concluída: nem o CDN nem o crawler devem guardar. */
const CACHE_IMAGE_UNVERIFIED = "no-store";

export const IMAGE_VALID = "valid";
export const IMAGE_INVALID = "invalid";
export const IMAGE_TRANSIENT = "transient";

const IMAGE_VALID_TTL_MS = 10 * 60_000;
const IMAGE_INVALID_TTL_MS = 2 * 60_000;
/** Abaixo disto não vale a pena abrir a ligação; conta como transitório. */
const IMAGE_MIN_PROBE_MS = 100;

/**
 * Resultado definitivo (valid/invalid) só com resposta HTTP conclusiva;
 * 5xx, 408, 429, timeout e erro de rede são transitórios.
 */
export function classifyImageResponse(status, contentType) {
  const type = String(contentType || "").split(";")[0].trim().toLowerCase();
  if (status === 200 || status === 206) {
    return IMAGE_CONTENT_TYPES.has(type) ? IMAGE_VALID : IMAGE_INVALID;
  }
  if (status === 408 || status === 429 || status >= 500) return IMAGE_TRANSIENT;
  return IMAGE_INVALID;
}

/**
 * @param {{
 *   repo: ReturnType<typeof createFirestoreCatalogRepo>,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number,
 *   logger?: {warn: Function},
 *   emulator?: {shellOrigin: string, hosts: Set<string>},
 *   timeouts?: {shellMs?: number, imageMs?: number, dataMs?: number, metaBudgetMs?: number},
 * }} deps
 */
export function createCatalogSocialMetaHandler(deps) {
  const repo = deps.repo;
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const now = deps.now || Date.now;
  const logger = deps.logger || console;
  const emulator = deps.emulator;
  const shellMs = deps.timeouts?.shellMs ?? 2500;
  const imageMs = deps.timeouts?.imageMs ?? 3000;
  const dataMs = deps.timeouts?.dataMs ?? 3000;
  // Leituras + verificação de imagens; a verificação usa só o que sobra deste orçamento.
  const metaBudgetMs = deps.timeouts?.metaBudgetMs ?? 4500;

  const shellCache = new Map(); // origin → {html, fetchedAt}
  const imageCache = new TtlCache(500);
  const metaCache = new TtlCache(1000);
  const domainCache = new TtlCache(500);

  async function getShell(origin) {
    const t = now();
    const cached = shellCache.get(origin);
    if (cached && t - cached.fetchedAt < 60_000) return cached.html;
    try {
      const res = await withTimeout(
        fetchImpl(`${origin}/index.html`, {
          redirect: "manual",
          headers: {"user-agent": "MasterPalm-catalogSocialMeta/1"},
        }),
        shellMs,
        "shell",
      );
      const type = String(res.headers.get("content-type") || "");
      if (res.status === 200 && type.toLowerCase().startsWith("text/html")) {
        const html = await res.text();
        if (Buffer.byteLength(html, "utf8") <= SHELL_MAX_BYTES) {
          shellCache.set(origin, {html, fetchedAt: t});
          return html;
        }
      }
      logger.warn("[catalogSocialMeta] shell_unusable", {status: res.status});
    } catch (e) {
      logger.warn("[catalogSocialMeta] shell_fetch_failed", {type: e?.name || "Error"});
    }
    return cached ? cached.html : null;
  }

  /** @returns {Promise<"valid"|"invalid"|"transient">} transitório nunca entra no cache. */
  async function probeImage(url, kind, deadline) {
    if (!isAllowedImageUrl(url)) return IMAGE_INVALID;
    const t = now();
    const hit = imageCache.get(url, t);
    if (hit !== undefined) return hit;
    const remaining = deadline - t;
    if (remaining < IMAGE_MIN_PROBE_MS) {
      logger.warn("[catalogSocialMeta] image_probe_transient", {kind, reason: "budget"});
      return IMAGE_TRANSIENT;
    }
    const budget = Math.min(imageMs, remaining);
    let state;
    try {
      const res = await withTimeout(
        fetchImpl(url, {method: "GET", redirect: "manual", headers: {range: "bytes=0-0"}}),
        budget,
        "image",
      );
      state = classifyImageResponse(res.status, res.headers.get("content-type"));
      try {
        await res.body?.cancel?.();
      } catch (_) {}
      if (state === IMAGE_TRANSIENT) {
        logger.warn("[catalogSocialMeta] image_probe_transient", {kind, reason: "http", status: res.status});
      }
    } catch (e) {
      const timedOut = String(e?.message || "").startsWith("timeout:");
      logger.warn("[catalogSocialMeta] image_probe_transient", {kind, reason: timedOut ? "timeout" : "network"});
      state = IMAGE_TRANSIENT;
    }
    if (state !== IMAGE_TRANSIENT) {
      imageCache.set(url, state, state === IMAGE_VALID ? IMAGE_VALID_TTL_MS : IMAGE_INVALID_TTL_MS, now());
    }
    return state;
  }

  async function domainLojaId(host) {
    const t = now();
    const hit = domainCache.get(host, t);
    if (hit !== undefined) return hit;
    const lojaId = await resolveCustomDomainLojaId(repo, host);
    domainCache.set(host, lojaId, 5 * 60_000, t);
    return lojaId;
  }

  /** Só leituras do Firestore; null quando não há prévia para este host/loja. */
  async function resolveData(host, hostInfo, parsed) {
    let ownerLojaId = null;
    if (hostInfo.kind === "candidate") {
      ownerLojaId = await domainLojaId(host);
      if (!ownerLojaId) return null;
    }

    const lojaId = await resolvePublicStoreId(repo, parsed.storeSegment);
    if (!lojaId) return null;
    if (ownerLojaId) {
      const ownerCanonical = await resolvePublicStoreId(repo, ownerLojaId);
      if (ownerCanonical !== lojaId) return null;
    }

    const [cfg, product] = await Promise.all([
      repo.getConfig(lojaId),
      parsed.productTarget ? resolveVisibleProduct(repo, lojaId, parsed.productTarget) : null,
    ]);
    return {cfg, product};
  }

  /**
   * Imagem válida ou com verificação transitória mantém a URL (já na allowlist);
   * só a inválida cai no fallback. Transitória publicada → degraded (sem cache).
   * @returns {Promise<{meta: object, degraded: boolean}>}
   */
  async function buildMeta(host, parsed, {cfg, product}, deadline) {
    const storeName = pickStoreName(cfg);
    const siteName = storeName || "Catálogo online";
    const logo = pickStoreLogo(cfg);
    const productImage = product ? pickProductImage(product.data) : null;
    const [logoState, productImageState] = await Promise.all([
      logo ? probeImage(logo, "logo", deadline) : IMAGE_INVALID,
      productImage ? probeImage(productImage, "product", deadline) : IMAGE_INVALID,
    ]);
    const logoUsable = logoState !== IMAGE_INVALID;
    const storeImage = logoUsable ? logo : NEUTRAL_IMAGE_URL;
    const storeImageUnverified = logoState === IMAGE_TRANSIENT;

    if (product) {
      const productImageUsable = productImageState !== IMAGE_INVALID;
      const name = cleanText(pickProductName(product.data), TITLE_MAX);
      const title = cleanText(storeName ? `${name} | ${storeName}` : name, TITLE_MAX);
      const baseDescription =
        pickProductDescription(product.data) ||
        (storeName ? `Confira ${name} em ${storeName}.` : `Confira ${name}.`);
      const price = resolveStorefrontPrice(product.data, now());
      const description = cleanText(
        price.text ? `${price.text} — ${baseDescription}` : baseDescription,
        DESCRIPTION_MAX,
      );
      return {
        meta: {
          title,
          description,
          url: buildCanonicalUrl(host, parsed.storeSegment, parsed.keptParams, parsed.productTarget),
          siteName: cleanText(siteName, TITLE_MAX),
          image: productImageUsable ? productImage : storeImage,
          type: "product",
          largeImage: productImageUsable,
        },
        degraded: productImageUsable ? productImageState === IMAGE_TRANSIENT : storeImageUnverified,
      };
    }

    const title = cleanText(storeName ? `${storeName} | Catálogo online` : "Catálogo online", TITLE_MAX);
    const description = cleanText(
      pickStoreDescription(cfg) ||
        (storeName ? `Confira os produtos de ${storeName}.` : "Confira os produtos deste catálogo."),
      DESCRIPTION_MAX,
    );
    return {
      meta: {
        title,
        description,
        url: buildCanonicalUrl(host, parsed.storeSegment, parsed.keptParams, null),
        siteName: cleanText(siteName, TITLE_MAX),
        image: storeImage,
        type: "website",
        largeImage: false,
      },
      degraded: storeImageUnverified,
    };
  }

  async function metaFor(host, hostInfo, parsed) {
    const key = `${host}|${parsed.storeSegment}|${parsed.productTarget ?? ""}|${new URLSearchParams(
      parsed.keptParams,
    ).toString()}`;
    const t = now();
    const hit = metaCache.get(key, t);
    if (hit !== undefined) return hit;
    try {
      const data = await withTimeout(resolveData(host, hostInfo, parsed), dataMs, "data");
      const out = data ? await buildMeta(host, parsed, data, t + metaBudgetMs) : {meta: null, degraded: false};
      if (!out.degraded) metaCache.set(key, out, 60_000, now());
      return out;
    } catch (e) {
      logger.warn("[catalogSocialMeta] meta_failed", {type: e?.name || "Error"});
      return {meta: null, degraded: true};
    }
  }

  return async function catalogSocialMetaHandler(req, res) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.set("Allow", "GET, HEAD");
      return res.status(405).send("Method not allowed");
    }
    const host = normalizeHost(requestHost(req));
    const hostInfo = classifyHost(host, {emulator});
    const parsed = hostInfo.kind === "invalid" ? null : parseCatalogRequest(req.originalUrl || req.url);

    const [shell, result] = await Promise.all([
      getShell(hostInfo.shellOrigin),
      parsed ? metaFor(host, hostInfo, parsed) : Promise.resolve({meta: null, degraded: false}),
    ]);

    res.set("Content-Type", "text/html; charset=utf-8");
    res.set("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    res.set("X-Content-Type-Options", "nosniff");

    if (shell == null) {
      res.set("Cache-Control", "no-store");
      res.set("Retry-After", "2");
      return res
        .status(503)
        .send(
          '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8">' +
            '<meta http-equiv="refresh" content="2"><title>Carregando…</title></head>' +
            "<body></body></html>",
        );
    }

    const injected = result.meta ? injectMetaBlock(shell, buildMetaBlock(result.meta)) : null;
    if (injected) {
      res.set("Cache-Control", result.degraded ? CACHE_IMAGE_UNVERIFIED : CACHE_RESOLVED);
      return res.status(200).send(injected);
    }
    res.set("Cache-Control", result.degraded ? CACHE_DEGRADED : CACHE_GENERIC);
    return res.status(200).send(shell);
  };
}
