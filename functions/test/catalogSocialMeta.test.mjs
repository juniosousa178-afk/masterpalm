import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

import {
  CONFIG_FIELDS,
  DEFAULT_SHELL_ORIGIN,
  IMAGE_INVALID,
  IMAGE_TRANSIENT,
  IMAGE_VALID,
  LOJA_FIELDS,
  NEUTRAL_IMAGE_URL,
  PRODUCT_FIELDS,
  SOCIAL_META_END,
  SOCIAL_META_START,
  classifyHost,
  classifyImageResponse,
  cleanText,
  formatStorefrontPrice,
  resolveStorefrontPrice,
  createCatalogSocialMetaHandler,
  emulatorConfigFromEnv,
  escapeHtml,
  isAllowedImageUrl,
  isProductPublicInStorefront,
  normalizeHost,
  parseCatalogRequest,
  parseQtd,
  somarCelula,
} from "../src/catalogSocialMeta.js";

const SHELL = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");

const APP = "app.mastepalm.com.br";
const NATHY_DOMAIN = "catalogo.nathypratasefolheados.com.br";
const BUCKET_URL = "https://firebasestorage.googleapis.com/v0/b/masterpalm-58c46.appspot.com/o";
const img = (name) => `${BUCKET_URL}/${encodeURIComponent(`fixtures/${name}`)}?alt=media&token=t-${name}`;

const NATHY_LOGO = img("nathy-logo.png");
const ANEL_IMG = img("anel.jpg");
const OUTRA_LOGO = img("outra-logo.png");
const BROKEN_IMG = img("broken.jpg");
const PDF_LOGO = img("logo.pdf");

function baseData() {
  return {
    lojas: {
      "nathy-pratas-e-folheados": {slug: "nathy-pratas-e-folheados", ativo: true, ownerEmail: "privado@example.test"},
      "outra-loja": {slug: "outra-loja", ativo: true},
      "loja-inativa": {slug: "loja-inativa", ativo: false},
      "loja-nao-publicada": {slug: "loja-nao-publicada", published: false},
      "loja-status-inativo": {slug: "loja-status-inativo", status: "Inativo"},
      "loja-catalogo-off": {slug: "loja-catalogo-off", catalogoAtivo: false},
      "loja-antiga": {redirectTo: "nathy-pratas-e-folheados"},
      "abc123": {slug: "slug-da-abc", ativo: true},
      "loja-sem-logo": {ativo: true},
      "loja-logo-pdf": {ativo: true},
    },
    domains: {
      [NATHY_DOMAIN]: {status: "active", verified: true, lojaId: "nathy-pratas-e-folheados"},
      "catalogo.dominio-pendente.com.br": {status: "active", verified: false, lojaId: "outra-loja"},
      "catalogo.dominio-ativo-pt.com.br": {status: "ativo", verified: true, lojaId: "outra-loja"},
    },
    configs: {
      "nathy-pratas-e-folheados": {
        nome: "Nathy Pratas e Folheados",
        media: {mobile: {logoUrl: NATHY_LOGO}},
        sobreLojaCatalogo: {subtitulo: "Pratas e folheados com garantia"},
        cpf: "000.000.000-00",
        telefone: "+55 11 90000-0000",
        email: "dona@example.test",
        mp: {access_token: "APP_USR-SECRETO"},
      },
      "outra-loja": {nomeLoja: "Outra Loja", logoUrl: OUTRA_LOGO},
      "abc123": {nome: "Loja ABC"},
      "loja-sem-logo": {nome: "Minha loja"},
      "loja-logo-pdf": {nome: "Loja PDF", logo: PDF_LOGO},
    },
    produtos: {
      "nathy-pratas-e-folheados": {
        "anel-prata": {
          ativo: true,
          slug: "anel-prata-925",
          nome: "Anel Prata 925",
          descricao_curta: "Anel em prata 925 legítima",
          imagem_principal: ANEL_IMG,
          estoque: 3,
          custo: 12.5,
          fornecedor: "Fornecedor Secreto",
        },
        "colar-sem-estoque": {ativo: true, nome: "Colar Esgotado", estoque: 0, imagem_principal: ANEL_IMG},
        "brinco-oculto": {ativo: true, nome: "Brinco Oculto", estoque: 5, ocultar_catalogo: true},
        "brinco-nao-publicado": {ativo: true, nome: "Brinco Rascunho", estoque: 5, publicadoNoCatalogo: false},
        "brinco-publicar-false": {ativo: true, nome: "Brinco Publicar False", estoque: 5, publicar: false},
        "brinco-exibir-false": {ativo: true, nome: "Brinco Exibir False", estoque: 5, exibir_no_catalogo: false},
        "brinco-catalog-off": {ativo: true, nome: "Brinco Catalog Off", estoque: 5, catalog_ativo: false},
        "brinco-inativo": {ativo: false, nome: "Brinco Inativo", estoque: 5},
        "pulseira-variacoes": {
          ativo: true,
          nome: "Pulseira Variações",
          estoque: 0,
          variacoes: {P: {Prata: {_sem_extra: 2, __custoUnitario: 99}}},
          imagens: [ANEL_IMG],
        },
        "pulseira-so-custo": {
          ativo: true,
          nome: "Pulseira Só Custo",
          variacoes: {P: {Prata: {__custoUnitario: 50}}},
        },
        "tornozeleira-texto": {ativo: true, nome: "Tornozeleira Texto", estoque_atual: "4"},
        "tornozeleira-decimal": {ativo: true, nome: "Tornozeleira Decimal", estoque_atual: "2.5"},
        "tornozeleira-null-cai-quantidade": {ativo: true, nome: "Tornozeleira Qtd", estoque: null, quantidade: 2},
        "tornozeleira-prioridade": {ativo: true, nome: "Tornozeleira Prioridade", estoque_atual: 0, estoque: 9},
        "por-tamanho": {ativo: true, nome: "Por Tamanho", estoquePorTamanho: {P: 0, M: 1}},
        "por-cor": {ativo: true, nome: "Por Cor", estoquePorCor: {Azul: "2"}},
        "imagem-quebrada": {ativo: true, nome: "Imagem Quebrada", estoque: 1, imagem_principal: BROKEN_IMG},
        "imagem-externa": {ativo: true, nome: "Imagem Externa", estoque: 1, imagem_principal: "https://evil.example/x.jpg"},
        "xss": {
          ativo: true,
          slug: "xss",
          nome: "\"><script>alert(1)</script>",
          descricao: "<img src=x onerror=alert(2)> & 'aspas'",
          estoque: 1,
        },
      },
      "outra-loja": {
        "produto-da-outra": {ativo: true, slug: "anel-prata-925", nome: "Produto da Outra Loja", estoque: 1},
        "exclusivo-outra": {ativo: true, nome: "Exclusivo Outra", estoque: 1},
      },
    },
  };
}

function makeRepo(data = baseData(), {delayMs = 0, countOverride} = {}) {
  const calls = [];
  const pick = (obj, fields) => {
    if (!obj) return null;
    const out = {};
    for (const f of fields) {
      const [head, ...rest] = f.split(".");
      if (!(head in obj)) continue;
      if (!rest.length) {
        out[head] = obj[head];
        continue;
      }
      let src = obj[head];
      let dst = (out[head] ??= {});
      for (let i = 0; i < rest.length; i++) {
        if (src == null || typeof src !== "object" || !(rest[i] in src)) break;
        if (i === rest.length - 1) dst[rest[i]] = src[rest[i]];
        else {
          dst = dst[rest[i]] ??= {};
          src = src[rest[i]];
        }
      }
    }
    return out;
  };
  const wait = () => (delayMs ? new Promise((r) => setTimeout(r, delayMs)) : Promise.resolve());
  return {
    calls,
    async getLoja(id) {
      calls.push(["getLoja", id]);
      await wait();
      return pick(data.lojas[id], LOJA_FIELDS);
    },
    async findLojaIdBySlug(slug) {
      calls.push(["findLojaIdBySlug", slug]);
      await wait();
      return Object.keys(data.lojas).sort().find((id) => data.lojas[id].slug === slug) ?? null;
    },
    async getDomain(id) {
      calls.push(["getDomain", id]);
      await wait();
      return data.domains[id] ? {...data.domains[id]} : null;
    },
    async getConfig(lojaId) {
      calls.push(["getConfig", lojaId]);
      await wait();
      return pick(data.configs[lojaId], CONFIG_FIELDS);
    },
    async getProduto(lojaId, id) {
      calls.push(["getProduto", lojaId, id]);
      await wait();
      const p = data.produtos[lojaId]?.[id];
      return p ? {id, data: pick(p, PRODUCT_FIELDS)} : null;
    },
    async findProdutosBySlug(lojaId, slug) {
      calls.push(["findProdutosBySlug", lojaId, slug]);
      await wait();
      const all = data.produtos[lojaId] || {};
      return Object.keys(all)
        .sort()
        .filter((id) => all[id].slug === slug && all[id].ativo === true)
        .map((id) => ({id, data: pick(all[id], PRODUCT_FIELDS)}));
    },
    async countAtivosBefore(lojaId, id) {
      calls.push(["countAtivosBefore", lojaId, id]);
      if (countOverride) return countOverride(lojaId, id);
      const all = data.produtos[lojaId] || {};
      return Object.keys(all).filter((k) => all[k].ativo === true && k < id).length;
    },
  };
}

function makeFetch({shell = SHELL, shellStatus = 200, images, failShell = false} = {}) {
  const calls = [];
  const imageMap = images ?? {
    [NATHY_LOGO]: {status: 200, type: "image/png"},
    [ANEL_IMG]: {status: 206, type: "image/jpeg"},
    [OUTRA_LOGO]: {status: 200, type: "image/webp"},
    [BROKEN_IMG]: {status: 404, type: "application/json"},
    [PDF_LOGO]: {status: 200, type: "image/pdf"},
  };
  const fetchImpl = async (url, init = {}) => {
    calls.push({url: String(url), init});
    const headers = (type) => ({get: (k) => (k.toLowerCase() === "content-type" ? type : null)});
    if (String(url).endsWith("/index.html")) {
      if (failShell) throw new Error("network down");
      return {status: shellStatus, headers: headers("text/html; charset=utf-8"), text: async () => shell};
    }
    const hit = imageMap[String(url)];
    if (!hit) return {status: 404, headers: headers("text/plain"), body: null};
    return {status: hit.status, headers: headers(hit.type), body: {cancel: async () => {}}};
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    set(k, v) {
      this.headers[k.toLowerCase()] = v;
      return this;
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    send(b) {
      this.body = b;
      return this;
    },
  };
}

async function run(url, {host = APP, method = "GET", repo, fetchImpl, headerName = "x-fh-requested-host", ...rest} = {}) {
  const r = repo ?? makeRepo();
  const f = fetchImpl ?? makeFetch();
  const handler = createCatalogSocialMetaHandler({repo: r, fetchImpl: f, logger: {warn() {}}, ...rest});
  const res = mockRes();
  await handler({method, url, originalUrl: url, headers: {[headerName]: host}}, res);
  return {res, repo: r, fetchImpl: f, html: res.body};
}

function metaBlock(html) {
  const s = html.indexOf(SOCIAL_META_START);
  const e = html.indexOf(SOCIAL_META_END);
  assert.ok(s >= 0 && e > s, "bloco de metadados presente");
  return html.slice(s, e + SOCIAL_META_END.length);
}

function decode(v) {
  return v
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function prop(html, name) {
  const block = metaBlock(html);
  const re = new RegExp(`<meta (?:property|name)="${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}" content="([^"]*)">`);
  const m = re.exec(block);
  return m ? decode(m[1]) : null;
}

function title(html) {
  const m = /<title>([^<]*)<\/title>/.exec(metaBlock(html));
  return m ? decode(m[1]) : null;
}

function outsideBlock(html) {
  const s = html.indexOf(SOCIAL_META_START);
  const e = html.indexOf(SOCIAL_META_END) + SOCIAL_META_END.length;
  return [html.slice(0, s), html.slice(e)];
}

// ---------------------------------------------------------------------------

describe("shell real (web/index.html)", () => {
  test("tem exatamente um par de marcadores", () => {
    assert.equal(SHELL.split(SOCIAL_META_START).length, 2);
    assert.equal(SHELL.split(SOCIAL_META_END).length, 2);
    assert.ok(SHELL.indexOf(SOCIAL_META_START) < SHELL.indexOf(SOCIAL_META_END));
    const block = metaBlock(SHELL);
    for (const tag of ["<title>", "name=\"description\"", "rel=\"canonical\"", "og:image", "twitter:card"]) {
      assert.ok(block.includes(tag), `bloco estático contém ${tag}`);
    }
    const [before, after] = outsideBlock(SHELL);
    assert.ok(!/og:|twitter:|<title>|rel="canonical"|name="description"/.test(before + after));
  });
});

describe("1. metadados da Nathy (loja)", () => {
  test("título, descrição, logo e og:url próprios", async () => {
    const {res, html} = await run("/loja/nathy-pratas-e-folheados");
    assert.equal(res.statusCode, 200);
    assert.equal(title(html), "Nathy Pratas e Folheados | Catálogo online");
    assert.equal(prop(html, "og:title"), "Nathy Pratas e Folheados | Catálogo online");
    assert.equal(prop(html, "og:description"), "Pratas e folheados com garantia");
    assert.equal(prop(html, "og:site_name"), "Nathy Pratas e Folheados");
    assert.equal(prop(html, "og:image"), NATHY_LOGO);
    assert.equal(prop(html, "og:type"), "website");
    assert.equal(prop(html, "twitter:card"), "summary");
    assert.equal(prop(html, "og:url"), `https://${APP}/loja/nathy-pratas-e-folheados`);
    assert.ok(metaBlock(html).includes(`<link rel="canonical" href="https://${APP}/loja/nathy-pratas-e-folheados">`));
    assert.equal(res.headers["cache-control"], "public, max-age=300, s-maxage=300");
    assert.equal(res.headers["content-type"], "text/html; charset=utf-8");
    assert.equal(res.headers["cross-origin-opener-policy"], "same-origin-allow-popups");
  });
});

describe("2. produtos da Nathy", () => {
  test("produto por slug: nome, descrição curta, imagem e og:type product", async () => {
    const {html} = await run("/loja/nathy-pratas-e-folheados?prod=anel-prata-925");
    assert.equal(title(html), "Anel Prata 925 | Nathy Pratas e Folheados");
    assert.equal(prop(html, "og:description"), "Anel em prata 925 legítima");
    assert.equal(prop(html, "og:image"), ANEL_IMG);
    assert.equal(prop(html, "og:type"), "product");
    assert.equal(prop(html, "twitter:card"), "summary_large_image");
    assert.equal(
      prop(html, "og:url"),
      `https://${APP}/loja/nathy-pratas-e-folheados?prod=anel-prata-925`,
    );
  });

  test("produto por id do documento", async () => {
    const {html} = await run("/loja/nathy-pratas-e-folheados?prod=anel-prata");
    assert.equal(title(html), "Anel Prata 925 | Nathy Pratas e Folheados");
  });

  test("variação com estoque e imagem de `imagens[0]`", async () => {
    const {html} = await run("/loja/nathy-pratas-e-folheados?prod=pulseira-variacoes");
    assert.equal(title(html), "Pulseira Variações | Nathy Pratas e Folheados");
    assert.equal(prop(html, "og:image"), ANEL_IMG);
    assert.equal(prop(html, "og:description"), "Confira Pulseira Variações em Nathy Pratas e Folheados.");
  });
});

describe("3. outras lojas", () => {
  test("loja diferente usa nome/logo próprios", async () => {
    const {html} = await run("/loja/outra-loja");
    assert.equal(title(html), "Outra Loja | Catálogo online");
    assert.equal(prop(html, "og:image"), OUTRA_LOGO);
    assert.equal(prop(html, "og:description"), "Confira os produtos de Outra Loja.");
    assert.ok(!html.includes("Nathy Pratas e Folheados | "));
  });

  test("nome placeholder 'Minha loja' não é usado", async () => {
    const {html} = await run("/loja/loja-sem-logo");
    assert.equal(title(html), "Catálogo online");
    assert.equal(prop(html, "og:site_name"), "Catálogo online");
  });
});

describe("4. domínios personalizados", () => {
  test("domínio ativo e verificado da mesma loja", async () => {
    const {html} = await run("/loja/nathy-pratas-e-folheados?prod=anel-prata-925", {host: NATHY_DOMAIN});
    assert.equal(title(html), "Anel Prata 925 | Nathy Pratas e Folheados");
    assert.equal(
      prop(html, "og:url"),
      `https://${NATHY_DOMAIN}/loja/nathy-pratas-e-folheados?prod=anel-prata-925`,
    );
  });

  test("apex resolve via catalogo.{host}, www e porta normalizados", async () => {
    const {html, repo} = await run("/loja/nathy-pratas-e-folheados", {host: "www.nathypratasefolheados.com.br:443"});
    assert.equal(title(html), "Nathy Pratas e Folheados | Catálogo online");
    assert.deepEqual(
      repo.calls.filter((c) => c[0] === "getDomain").map((c) => c[1]),
      ["nathypratasefolheados.com.br", NATHY_DOMAIN],
    );
    assert.equal(prop(html, "og:url"), "https://nathypratasefolheados.com.br/loja/nathy-pratas-e-folheados");
  });

  test("domínio não verificado ou status fora de 'active' → shell inalterado", async () => {
    for (const host of ["catalogo.dominio-pendente.com.br", "catalogo.dominio-ativo-pt.com.br"]) {
      const {html} = await run("/loja/outra-loja", {host});
      assert.equal(html, SHELL, host);
    }
  });

  test("host desconhecido → shell inalterado, sem ler loja/produto", async () => {
    const {html, repo} = await run("/loja/nathy-pratas-e-folheados?prod=anel-prata-925", {host: "evil.example.com"});
    assert.equal(html, SHELL);
    assert.ok(repo.calls.every((c) => c[0] === "getDomain"));
  });

  test("x-forwarded-host é aceite quando x-fh-requested-host falta", async () => {
    const {html} = await run("/loja/outra-loja", {headerName: "x-forwarded-host"});
    assert.equal(title(html), "Outra Loja | Catálogo online");
  });
});

describe("5. links sem domínio personalizado", () => {
  test("hosts da plataforma e canal de preview geram prévia; shell vem do site certo", async () => {
    for (const [host, origin] of [
      ["masterpalm-58c46.web.app", DEFAULT_SHELL_ORIGIN],
      ["mastepalm.web.app", "https://mastepalm.web.app"],
      ["gestao.mastepalm.com.br", DEFAULT_SHELL_ORIGIN],
      ["masterpalm-58c46--og-test-abc123.web.app", "https://masterpalm-58c46--og-test-abc123.web.app"],
    ]) {
      const {html, fetchImpl} = await run("/loja/outra-loja", {host});
      assert.equal(title(html), "Outra Loja | Catálogo online", host);
      assert.equal(prop(html, "og:url"), `https://${host}/loja/outra-loja`);
      assert.equal(fetchImpl.calls[0].url, `${origin}/index.html`);
    }
  });

  test("subdomínio de preview de outro projeto não é aceito", () => {
    assert.equal(classifyHost("outroprojeto--x.web.app").kind, "candidate");
    assert.equal(classifyHost("masterpalm-58c46--x.web.app.evil.com").kind, "candidate");
  });
});

describe("6. produtos ocultos", () => {
  for (const id of [
    "brinco-oculto",
    "brinco-nao-publicado",
    "brinco-publicar-false",
    "brinco-exibir-false",
    "brinco-catalog-off",
    "brinco-inativo",
  ]) {
    test(`${id} → prévia da loja, sem vazar o produto`, async () => {
      const {html} = await run(`/loja/nathy-pratas-e-folheados?prod=${id}`);
      assert.equal(title(html), "Nathy Pratas e Folheados | Catálogo online");
      assert.equal(prop(html, "og:url"), `https://${APP}/loja/nathy-pratas-e-folheados`);
      assert.ok(!/Brinco/.test(html));
    });
  }
});

describe("7. produtos sem estoque (regra da vitrine)", () => {
  test("sem estoque → prévia da loja", async () => {
    const {html} = await run("/loja/nathy-pratas-e-folheados?prod=colar-sem-estoque");
    assert.equal(title(html), "Nathy Pratas e Folheados | Catálogo online");
    assert.ok(!html.includes("Colar Esgotado"));
  });

  test("paridade de estoque com CatalogEstoqueHelper", async () => {
    const expected = {
      "pulseira-so-custo": false,
      "tornozeleira-texto": true,
      "tornozeleira-decimal": false,
      "tornozeleira-null-cai-quantidade": true,
      "tornozeleira-prioridade": false,
      "por-tamanho": true,
      "por-cor": true,
    };
    const produtos = baseData().produtos["nathy-pratas-e-folheados"];
    for (const [id, visible] of Object.entries(expected)) {
      assert.equal(isProductPublicInStorefront(produtos[id]), visible, id);
    }
  });

  test("helpers numéricos seguem o Dart", () => {
    assert.equal(parseQtd("7"), 7);
    assert.equal(parseQtd(" -3 "), -3);
    assert.equal(parseQtd("0x10"), 16);
    assert.equal(parseQtd("2.5"), 0);
    assert.equal(parseQtd(2.9), 2);
    assert.equal(parseQtd(true), 0);
    assert.equal(parseQtd([5]), 0);
    assert.equal(somarCelula({a: 1, b: "2", __custoUnitario: 50}), 3);
    assert.equal(somarCelula(-1.7), -1);
    assert.throws(() => parseQtd(Number.NaN));
    assert.equal(isProductPublicInStorefront({ativo: true, estoque: Number.NaN}), false);
    assert.equal(isProductPublicInStorefront({ativo: true, variacoes: {P: {A: 2, B: -2}}}), false);
  });

  test("produto além dos 1000 primeiros ativos (limit da vitrine) → loja", async () => {
    const repo = makeRepo(baseData(), {countOverride: () => 1000});
    const {html} = await run("/loja/nathy-pratas-e-folheados?prod=anel-prata-925", {repo});
    assert.equal(title(html), "Nathy Pratas e Folheados | Catálogo online");
  });
});

describe("8. produtos inexistentes", () => {
  test("prod desconhecido → prévia da loja sem prod no og:url", async () => {
    const {html} = await run("/loja/nathy-pratas-e-folheados?prod=nao-existe&ref=v1");
    assert.equal(title(html), "Nathy Pratas e Folheados | Catálogo online");
    assert.equal(prop(html, "og:url"), `https://${APP}/loja/nathy-pratas-e-folheados?ref=v1`);
  });

  test("prod maior que 160 caracteres é ignorado (como catalogSanitizeProdQuery)", async () => {
    const {html, repo} = await run(`/loja/nathy-pratas-e-folheados?prod=${"a".repeat(161)}`);
    assert.equal(title(html), "Nathy Pratas e Folheados | Catálogo online");
    assert.ok(!repo.calls.some((c) => c[0] === "getProduto"));
  });

  test("id inválido para Firestore não quebra", async () => {
    const {html} = await run("/loja/nathy-pratas-e-folheados?prod=__x__");
    assert.equal(title(html), "Nathy Pratas e Folheados | Catálogo online");
  });
});

describe("9. lojas inexistentes ou bloqueadas", () => {
  for (const seg of [
    "nao-existe",
    "loja-inativa",
    "loja-nao-publicada",
    "loja-status-inativo",
    "loja-catalogo-off",
    "..",
    "%2F",
  ]) {
    test(`/loja/${seg} → shell inalterado`, async () => {
      const {res, html} = await run(`/loja/${seg}`);
      assert.equal(res.statusCode, 200);
      assert.equal(html, SHELL);
      assert.equal(res.headers["cache-control"], "public, max-age=300, s-maxage=300");
    });
  }

  test("/loja/ sem segmento e caminhos de asset não consultam Firestore", async () => {
    for (const url of ["/loja/", "/loja", "/loja/assets/fonts/x.ttf"]) {
      const {html, repo} = await run(url);
      assert.equal(html, SHELL, url);
      assert.equal(repo.calls.length, 0, url);
    }
  });
});

describe("10. imagens inválidas", () => {
  test("imagem 404 → logo da loja", async () => {
    const {html} = await run("/loja/nathy-pratas-e-folheados?prod=imagem-quebrada");
    assert.equal(title(html), "Imagem Quebrada | Nathy Pratas e Folheados");
    assert.equal(prop(html, "og:image"), NATHY_LOGO);
    assert.equal(prop(html, "twitter:card"), "summary");
  });

  test("URL externa nunca é buscada", async () => {
    const {html, fetchImpl} = await run("/loja/nathy-pratas-e-folheados?prod=imagem-externa");
    assert.equal(prop(html, "og:image"), NATHY_LOGO);
    assert.ok(!fetchImpl.calls.some((c) => c.url.includes("evil.example")));
  });

  test("allowlist de URLs de imagem", () => {
    assert.equal(isAllowedImageUrl(ANEL_IMG), true);
    assert.equal(isAllowedImageUrl(ANEL_IMG.replace("https:", "http:")), false);
    assert.equal(isAllowedImageUrl(ANEL_IMG.replace("masterpalm-58c46.appspot.com", "outro.appspot.com")), false);
    assert.equal(isAllowedImageUrl("https://storage.googleapis.com/masterpalm-58c46.appspot.com/a.png"), true);
    assert.equal(isAllowedImageUrl("https://user:pw@firebasestorage.googleapis.com/v0/b/masterpalm-58c46.appspot.com/o/a"), false);
    assert.equal(isAllowedImageUrl("javascript:alert(1)"), false);
    assert.equal(isAllowedImageUrl("https://169.254.169.254/latest"), false);
  });

  test("timeout da imagem → URL original (allowlist) sem cache, sem travar", async () => {
    const slow = makeFetch();
    const fetchImpl = async (url, init) =>
      String(url).endsWith("/index.html") ? slow(url, init) : new Promise(() => {});
    const {html, res} = await run("/loja/nathy-pratas-e-folheados?prod=anel-prata-925", {
      fetchImpl,
      timeouts: {imageMs: 30},
    });
    assert.equal(title(html), "Anel Prata 925 | Nathy Pratas e Folheados");
    assert.equal(prop(html, "og:image"), ANEL_IMG);
    assert.equal(res.headers["cache-control"], "no-store");
  });
});

describe("11. logos indisponíveis", () => {
  test("sem logo → imagem neutra", async () => {
    const {html} = await run("/loja/loja-sem-logo");
    assert.equal(prop(html, "og:image"), NEUTRAL_IMAGE_URL);
  });

  test("logo servida como image/pdf → imagem neutra", async () => {
    const {html} = await run("/loja/loja-logo-pdf");
    assert.equal(prop(html, "og:image"), NEUTRAL_IMAGE_URL);
  });

  test("logo 404 → imagem neutra (nunca a logo de outra loja)", async () => {
    const fetchImpl = makeFetch({images: {[NATHY_LOGO]: {status: 404, type: "text/html"}}});
    const {html} = await run("/loja/nathy-pratas-e-folheados", {fetchImpl});
    assert.equal(prop(html, "og:image"), NEUTRAL_IMAGE_URL);
    assert.ok(!html.includes(OUTRA_LOGO));
  });
});

describe("12. XSS", () => {
  test("nome/descrição do produto são escapados", async () => {
    const {html} = await run("/loja/nathy-pratas-e-folheados?prod=xss");
    const block = metaBlock(html);
    assert.ok(!block.includes("<script>"));
    assert.ok(!block.includes("<img"));
    assert.ok(block.includes("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.equal(prop(html, "og:description"), "<img src=x onerror=alert(2)> & 'aspas'");
    assert.equal(block.match(/<script/g), null);
  });

  test("parâmetros de query com payload não escapam do atributo", async () => {
    const payload = encodeURIComponent("\"><script>alert(3)</script>");
    const {html} = await run(`/loja/nathy-pratas-e-folheados?prod=${payload}&ref=${payload}`);
    const block = metaBlock(html);
    assert.ok(!block.includes("<script>"));
    assert.ok(!/content="[^"]*"[^>]*><script/.test(block));
  });

  test("escapeHtml/cleanText", () => {
    assert.equal(escapeHtml(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
    assert.equal(cleanText("a\n\tb\u2028c   d", 100), "a b c d");
    assert.equal(cleanText("x".repeat(10), 5), "xxxx…");
  });
});

describe("13. isolamento multitenant", () => {
  test("produto de outra loja pedido sob a Nathy → prévia da Nathy", async () => {
    const {html} = await run("/loja/nathy-pratas-e-folheados?prod=exclusivo-outra");
    assert.equal(title(html), "Nathy Pratas e Folheados | Catálogo online");
    assert.ok(!html.includes("Exclusivo Outra"));
  });

  test("mesmo slug em duas lojas → cada loja vê o seu", async () => {
    const a = await run("/loja/nathy-pratas-e-folheados?prod=anel-prata-925");
    const b = await run("/loja/outra-loja?prod=anel-prata-925");
    assert.equal(title(a.html), "Anel Prata 925 | Nathy Pratas e Folheados");
    assert.equal(title(b.html), "Produto da Outra Loja | Outra Loja");
  });

  test("domínio da Nathy com caminho de outra loja → shell inalterado", async () => {
    const {html} = await run("/loja/outra-loja?prod=exclusivo-outra", {host: NATHY_DOMAIN});
    assert.equal(html, SHELL);
  });

  test("consultas de produto ficam sempre dentro da loja resolvida", async () => {
    const {repo} = await run("/loja/outra-loja?prod=anel-prata-925");
    for (const c of repo.calls.filter((x) => ["getProduto", "findProdutosBySlug", "countAtivosBefore"].includes(x[0]))) {
      assert.equal(c[1], "outra-loja");
    }
  });

  test("cache em memória separa host/loja/produto", async () => {
    const repo = makeRepo();
    const fetchImpl = makeFetch();
    const handler = createCatalogSocialMetaHandler({repo, fetchImpl, logger: {warn() {}}});
    const call = async (url, host) => {
      const res = mockRes();
      await handler({method: "GET", url, originalUrl: url, headers: {"x-fh-requested-host": host}}, res);
      return res.body;
    };
    assert.equal(title(await call("/loja/nathy-pratas-e-folheados", APP)), "Nathy Pratas e Folheados | Catálogo online");
    assert.equal(title(await call("/loja/outra-loja", APP)), "Outra Loja | Catálogo online");
    assert.equal(await call("/loja/outra-loja", NATHY_DOMAIN), SHELL);
    assert.equal(
      title(await call("/loja/nathy-pratas-e-folheados?prod=anel-prata-925", APP)),
      "Anel Prata 925 | Nathy Pratas e Folheados",
    );
  });
});

describe("14. compatibilidade com URLs antigas", () => {
  test("parâmetro legado `produto`", async () => {
    const {html} = await run("/loja/nathy-pratas-e-folheados?produto=anel-prata-925");
    assert.equal(title(html), "Anel Prata 925 | Nathy Pratas e Folheados");
    assert.equal(prop(html, "og:url"), `https://${APP}/loja/nathy-pratas-e-folheados?prod=anel-prata-925`);
  });

  test("id em maiúsculas, slug e redirectTo", async () => {
    for (const seg of ["NATHY-PRATAS-E-FOLHEADOS", "loja-antiga"]) {
      const {html} = await run(`/loja/${seg}`);
      assert.equal(title(html), "Nathy Pratas e Folheados | Catálogo online", seg);
      assert.equal(prop(html, "og:url"), `https://${APP}/loja/${seg}`);
    }
    const {html} = await run("/loja/slug-da-abc");
    assert.equal(title(html), "Loja ABC | Catálogo online");
  });

  test("barra final e subcaminhos", async () => {
    for (const url of ["/loja/outra-loja/", "/loja/outra-loja/pedido/123"]) {
      const {html} = await run(url);
      assert.equal(title(html), "Outra Loja | Catálogo online", url);
    }
  });

  test("ciclo de redirectTo não trava", async () => {
    const data = baseData();
    data.lojas.a = {redirectTo: "b"};
    data.lojas.b = {redirectTo: "a"};
    const {html} = await run("/loja/a", {repo: makeRepo(data)});
    assert.equal(html, SHELL);
  });
});

describe("15/16. parâmetros preservados e rastreamento removido", () => {
  test("ref/indicacao/cat ficam; v/t/tid/utm/fbclid/cart/diag saem", async () => {
    const {html} = await run(
      "/loja/nathy-pratas-e-folheados?prod=anel-prata-925&ref=vend1&indicacao=cli9&cat=aneis" +
        "&v=uidX&t=tokY&tid=trk1&utm_source=wa&fbclid=abc&cart=c1&diag=1&iosswfix=1&cacheReset=1",
    );
    const url = new URL(prop(html, "og:url"));
    assert.deepEqual([...url.searchParams.keys()], ["prod", "ref", "indicacao", "cat"]);
    assert.equal(url.searchParams.get("ref"), "vend1");
    assert.ok(!html.includes("tokY") && !html.includes("trk1") && !html.includes("uidX"));
  });

  test("parseCatalogRequest", () => {
    assert.deepEqual(parseCatalogRequest("/loja/x%20y?prod=%20p1%20&ref=r&ref=r2"), {
      storeSegment: "x y",
      productTarget: "p1",
      keptParams: [["ref", "r2"]],
    });
    assert.equal(parseCatalogRequest("/outra/x"), null);
    assert.equal(parseCatalogRequest("//evil.com/loja/x"), null);
    assert.equal(parseCatalogRequest("/loja//x"), null);
    assert.equal(parseCatalogRequest("/loja/%E0%A4%A"), null);
  });
});

describe("17. HTML do shell preservado", () => {
  test("fora do bloco, o HTML é idêntico ao index.html", async () => {
    const {html} = await run("/loja/nathy-pratas-e-folheados?prod=anel-prata-925");
    const [beforeOut, afterOut] = outsideBlock(html);
    const [beforeIn, afterIn] = outsideBlock(SHELL);
    assert.equal(beforeOut, beforeIn);
    assert.equal(afterOut, afterIn);
  });

  test("shell sem marcadores (deploy antigo) volta sem alterações", async () => {
    const legacy = SHELL.replace(SOCIAL_META_START, "").replace(SOCIAL_META_END, "");
    const {html} = await run("/loja/nathy-pratas-e-folheados", {fetchImpl: makeFetch({shell: legacy})});
    assert.equal(html, legacy);
  });

  test("marcadores duplicados → shell sem alterações", async () => {
    const dup = SHELL.replace(SOCIAL_META_END, `${SOCIAL_META_END}\n${SOCIAL_META_START}${SOCIAL_META_END}`);
    const {html} = await run("/loja/nathy-pratas-e-folheados", {fetchImpl: makeFetch({shell: dup})});
    assert.equal(html, dup);
  });

  test("shell indisponível sem cópia anterior → 503 no-store", async () => {
    const {res} = await run("/loja/nathy-pratas-e-folheados", {fetchImpl: makeFetch({failShell: true})});
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers["cache-control"], "no-store");
  });

  test("falha posterior do shell usa a última cópia boa", async () => {
    let fail = false;
    const ok = makeFetch();
    const fetchImpl = async (url, init) => {
      if (fail && String(url).endsWith("/index.html")) throw new Error("down");
      return ok(url, init);
    };
    let t = 0;
    const handler = createCatalogSocialMetaHandler({repo: makeRepo(), fetchImpl, now: () => t, logger: {warn() {}}});
    const res1 = mockRes();
    await handler({method: "GET", url: "/loja/outra-loja", headers: {"x-fh-requested-host": APP}}, res1);
    fail = true;
    t = 120_000;
    const res2 = mockRes();
    await handler({method: "GET", url: "/loja/outra-loja", headers: {"x-fh-requested-host": APP}}, res2);
    assert.equal(res2.statusCode, 200);
    assert.equal(title(res2.body), "Outra Loja | Catálogo online");
  });

  test("Firestore lento → shell inalterado com cache curto", async () => {
    const {res, html} = await run("/loja/nathy-pratas-e-folheados", {
      repo: makeRepo(baseData(), {delayMs: 200}),
      timeouts: {dataMs: 50},
    });
    assert.equal(html, SHELL);
    assert.equal(res.headers["cache-control"], "public, max-age=30, s-maxage=30");
  });

  test("HEAD responde como GET; POST é 405", async () => {
    const head = await run("/loja/outra-loja", {method: "HEAD"});
    assert.equal(head.res.statusCode, 200);
    const post = await run("/loja/outra-loja", {method: "POST"});
    assert.equal(post.res.statusCode, 405);
  });
});

describe("18. nenhuma informação privada exposta", () => {
  test("campos privados do produto/config/loja não aparecem", async () => {
    const outputs = [
      (await run("/loja/nathy-pratas-e-folheados")).html,
      (await run("/loja/nathy-pratas-e-folheados?prod=anel-prata-925")).html,
    ];
    for (const html of outputs) {
      for (const secret of [
        "Fornecedor Secreto",
        "12.5",
        "000.000.000-00",
        "90000-0000",
        "dona@example.test",
        "privado@example.test",
        "APP_USR-SECRETO",
      ]) {
        assert.ok(!html.includes(secret), secret);
      }
    }
  });

  test("field masks são listas fechadas de campos públicos", () => {
    const forbidden = /custo|fornecedor|cpf|cnpj|email|telefone|token|senha|password|endereco|cep|mp\b|preco_custo/i;
    for (const f of [...PRODUCT_FIELDS, ...CONFIG_FIELDS, ...LOJA_FIELDS]) {
      assert.ok(!forbidden.test(f), f);
    }
  });
});

describe("host / emulador", () => {
  test("normalizeHost", () => {
    assert.equal(normalizeHost("WWW.Exemplo.com.br:8080"), "exemplo.com.br");
    assert.equal(normalizeHost("a.com, b.com"), "a.com");
    assert.equal(normalizeHost("exemplo.com."), "exemplo.com");
    assert.equal(normalizeHost("[::1]:80"), "");
    assert.equal(normalizeHost("bad host"), "");
    assert.equal(normalizeHost("a..b"), "");
    assert.equal(normalizeHost(""), "");
  });

  test("modo emulador só com FUNCTIONS_EMULATOR=true e origem local", () => {
    const origin = "http://127.0.0.1:5055";
    assert.equal(emulatorConfigFromEnv({CATALOG_SOCIAL_META_EMULATOR_SHELL_ORIGIN: origin}), undefined);
    assert.equal(
      emulatorConfigFromEnv({FUNCTIONS_EMULATOR: "true", CATALOG_SOCIAL_META_EMULATOR_SHELL_ORIGIN: "https://evil.com"}),
      undefined,
    );
    const emulator = emulatorConfigFromEnv({FUNCTIONS_EMULATOR: "true", CATALOG_SOCIAL_META_EMULATOR_SHELL_ORIGIN: origin});
    assert.deepEqual(classifyHost("localhost", {emulator}), {kind: "platform", shellOrigin: origin});
    assert.deepEqual(classifyHost(NATHY_DOMAIN, {emulator}), {kind: "candidate", shellOrigin: origin});
    assert.equal(classifyHost("localhost").kind, "candidate");
  });
});

// ---------------------------------------------------------------------------
// Verificação de imagens: valid / invalid / transient, cache e arranque a frio
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIL_LOGO = "https://evil.example/logo.png";

/**
 * Passos por URL de imagem (o último repete):
 * {status, type} | {delayMs, status, type} | {hang: true} | {error: true}.
 */
function scriptedFetch(script) {
  const base = makeFetch();
  const seen = {};
  const fetchImpl = async (url, init) => {
    const u = String(url);
    const steps = script[u];
    if (!steps) return base(url, init);
    const i = (seen[u] = (seen[u] ?? -1) + 1);
    const step = steps[Math.min(i, steps.length - 1)];
    if (step.delayMs) await sleep(step.delayMs);
    if (step.hang) return new Promise(() => {});
    if (step.error) throw new TypeError("fetch failed");
    return {
      status: step.status,
      headers: {get: (k) => (k.toLowerCase() === "content-type" ? step.type : null)},
      body: {cancel: async () => {}},
    };
  };
  fetchImpl.count = (u) => (seen[u] ?? -1) + 1;
  fetchImpl.urls = () => [...base.calls.map((c) => c.url), ...Object.keys(seen)];
  return fetchImpl;
}

function makeHandler({fetchImpl, repo = makeRepo(), now, timeouts} = {}) {
  const logs = [];
  const handler = createCatalogSocialMetaHandler({
    repo,
    fetchImpl,
    now,
    timeouts,
    logger: {warn: (msg, data) => logs.push([msg, data])},
  });
  const call = async (url, host = APP) => {
    const res = mockRes();
    await handler({method: "GET", url, originalUrl: url, headers: {"x-fh-requested-host": host}}, res);
    return res;
  };
  return {call, logs};
}

const PNG_OK = {status: 200, type: "image/png"};
const JPG_OK = {status: 206, type: "image/jpeg"};

function assertShellPreserved(html) {
  const [before, after] = outsideBlock(html);
  const [sb, sa] = outsideBlock(SHELL);
  assert.equal(before, sb);
  assert.equal(after, sa);
}

describe("19. imagens: estados e cache (arranque a frio)", () => {
  test("classifyImageResponse distingue valid / invalid / transient", () => {
    assert.equal(classifyImageResponse(200, "image/png"), IMAGE_VALID);
    assert.equal(classifyImageResponse(206, "image/webp; charset=binary"), IMAGE_VALID);
    assert.equal(classifyImageResponse(200, "text/html"), IMAGE_INVALID);
    assert.equal(classifyImageResponse(200, null), IMAGE_INVALID);
    for (const s of [301, 302, 400, 401, 403, 404, 410]) assert.equal(classifyImageResponse(s, "image/png"), IMAGE_INVALID, `${s}`);
    for (const s of [408, 429, 500, 502, 503, 504]) assert.equal(classifyImageResponse(s, "text/html"), IMAGE_TRANSIENT, `${s}`);
  });

  test("1. imagem válida com resposta rápida → logo e cache normal", async () => {
    const {call} = makeHandler({fetchImpl: scriptedFetch({[NATHY_LOGO]: [PNG_OK]})});
    const res = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(prop(res.body, "og:image"), NATHY_LOGO);
    assert.equal(res.headers["cache-control"], "public, max-age=300, s-maxage=300");
  });

  test("2. imagem válida após atraso dentro do limite → logo e cache normal", async () => {
    const {call} = makeHandler({
      fetchImpl: scriptedFetch({[NATHY_LOGO]: [{delayMs: 60, ...PNG_OK}]}),
      timeouts: {imageMs: 1000},
    });
    const res = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(prop(res.body, "og:image"), NATHY_LOGO);
    assert.equal(res.headers["cache-control"], "public, max-age=300, s-maxage=300");
  });

  test("3. timeout transitório → logo da própria loja, no-store, log sem URL", async () => {
    const {call, logs} = makeHandler({fetchImpl: scriptedFetch({[NATHY_LOGO]: [{hang: true}]}), timeouts: {imageMs: 30}});
    const res = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(prop(res.body, "og:image"), NATHY_LOGO);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.deepEqual(logs, [["[catalogSocialMeta] image_probe_transient", {kind: "logo", reason: "timeout"}]]);
    assert.ok(!JSON.stringify(logs).includes("firebasestorage"));
  });

  test("4. HTTP 503 transitório → não é inválida, no-store", async () => {
    const {call, logs} = makeHandler({fetchImpl: scriptedFetch({[NATHY_LOGO]: [{status: 503, type: "text/html"}]})});
    const res = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(prop(res.body, "og:image"), NATHY_LOGO);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.deepEqual(logs[0], ["[catalogSocialMeta] image_probe_transient", {kind: "logo", reason: "http", status: 503}]);
  });

  test("4b. erro de rede → transitório", async () => {
    const {call} = makeHandler({fetchImpl: scriptedFetch({[NATHY_LOGO]: [{error: true}]})});
    const res = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(prop(res.body, "og:image"), NATHY_LOGO);
    assert.equal(res.headers["cache-control"], "no-store");
  });

  test("5. imagem comprovadamente inexistente (404) → neutra, cache normal, inválida guardada", async () => {
    let t = 1_000_000;
    const fetchImpl = scriptedFetch({[NATHY_LOGO]: [{status: 404, type: "application/json"}, PNG_OK]});
    const {call} = makeHandler({fetchImpl, now: () => t});
    const r1 = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(prop(r1.body, "og:image"), NEUTRAL_IMAGE_URL);
    assert.equal(r1.headers["cache-control"], "public, max-age=300, s-maxage=300");
    t += 61_000; // meta expira (60 s); inválida continua no cache (2 min)
    const r2 = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(prop(r2.body, "og:image"), NEUTRAL_IMAGE_URL);
    assert.equal(fetchImpl.count(NATHY_LOGO), 1);
    t += 120_000;
    const r3 = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(prop(r3.body, "og:image"), NATHY_LOGO);
    assert.equal(fetchImpl.count(NATHY_LOGO), 2);
  });

  test("6. MIME inválido → neutra (definitivo)", async () => {
    const {call} = makeHandler({fetchImpl: scriptedFetch({[NATHY_LOGO]: [{status: 200, type: "text/html"}]})});
    const res = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(prop(res.body, "og:image"), NEUTRAL_IMAGE_URL);
    assert.equal(res.headers["cache-control"], "public, max-age=300, s-maxage=300");
  });

  test("7. falha temporária seguida de sucesso → segundo pedido verificado e cacheável", async () => {
    const fetchImpl = scriptedFetch({[NATHY_LOGO]: [{hang: true}, PNG_OK]});
    const {call} = makeHandler({fetchImpl, now: () => 5_000, timeouts: {imageMs: 30}});
    const r1 = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(r1.headers["cache-control"], "no-store");
    const r2 = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(prop(r2.body, "og:image"), NATHY_LOGO);
    assert.equal(r2.headers["cache-control"], "public, max-age=300, s-maxage=300");
    assert.equal(fetchImpl.count(NATHY_LOGO), 2);
  });

  test("8. cache após falha temporária: nem imagem nem meta ficam guardados", async () => {
    const fetchImpl = scriptedFetch({[NATHY_LOGO]: [{status: 503, type: "text/html"}, {status: 503, type: "text/html"}, PNG_OK]});
    const {call} = makeHandler({fetchImpl, now: () => 5_000});
    for (let i = 0; i < 2; i++) {
      const r = await call("/loja/nathy-pratas-e-folheados");
      assert.equal(prop(r.body, "og:image"), NATHY_LOGO);
      assert.equal(r.headers["cache-control"], "no-store");
    }
    const r3 = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(r3.headers["cache-control"], "public, max-age=300, s-maxage=300");
    assert.equal(fetchImpl.count(NATHY_LOGO), 3);
  });

  test("9. cache após sucesso: válida reaproveitada mesmo com falha posterior do Storage", async () => {
    let t = 1_000_000;
    const fetchImpl = scriptedFetch({[NATHY_LOGO]: [PNG_OK, {status: 503, type: "text/html"}]});
    const {call} = makeHandler({fetchImpl, now: () => t});
    await call("/loja/nathy-pratas-e-folheados");
    t += 61_000; // meta expira; válida continua (10 min)
    const r2 = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(prop(r2.body, "og:image"), NATHY_LOGO);
    assert.equal(r2.headers["cache-control"], "public, max-age=300, s-maxage=300");
    assert.equal(fetchImpl.count(NATHY_LOGO), 1);
  });

  test("10. arranque a frio simulado com timeouts padrão: probe de 1,7 s → logo verificada", async () => {
    const fetchImpl = scriptedFetch({[NATHY_LOGO]: [{delayMs: 1700, ...PNG_OK}, PNG_OK]});
    const {call, logs} = makeHandler({fetchImpl, repo: makeRepo(baseData(), {delayMs: 150})});
    const r1 = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(prop(r1.body, "og:image"), NATHY_LOGO);
    assert.equal(r1.headers["cache-control"], "public, max-age=300, s-maxage=300");
    assert.deepEqual(logs, []);
  });

  test("11. foto de produto com timeout → foto original, card grande, no-store", async () => {
    const {call} = makeHandler({
      fetchImpl: scriptedFetch({[NATHY_LOGO]: [PNG_OK], [ANEL_IMG]: [{hang: true}]}),
      timeouts: {imageMs: 30},
    });
    const res = await call("/loja/nathy-pratas-e-folheados?prod=anel-prata-925");
    assert.equal(title(res.body), "Anel Prata 925 | Nathy Pratas e Folheados");
    assert.equal(prop(res.body, "og:image"), ANEL_IMG);
    assert.equal(prop(res.body, "twitter:card"), "summary_large_image");
    assert.equal(prop(res.body, "og:type"), "product");
    assert.equal(res.headers["cache-control"], "no-store");
    assertShellPreserved(res.body);
  });

  test("11b. foto válida com logo em timeout → resposta verificada (logo não usada)", async () => {
    const {call} = makeHandler({
      fetchImpl: scriptedFetch({[NATHY_LOGO]: [{hang: true}], [ANEL_IMG]: [JPG_OK]}),
      timeouts: {imageMs: 30},
    });
    const res = await call("/loja/nathy-pratas-e-folheados?prod=anel-prata-925");
    assert.equal(prop(res.body, "og:image"), ANEL_IMG);
    assert.equal(res.headers["cache-control"], "public, max-age=300, s-maxage=300");
  });

  test("12. logo de loja com timeout → logo, HTML fora do bloco intacto", async () => {
    const {call} = makeHandler({fetchImpl: scriptedFetch({[NATHY_LOGO]: [{hang: true}]}), timeouts: {imageMs: 30}});
    const res = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(title(res.body), "Nathy Pratas e Folheados | Catálogo online");
    assert.equal(prop(res.body, "og:image"), NATHY_LOGO);
    assert.equal(prop(res.body, "twitter:card"), "summary");
    assertShellPreserved(res.body);
  });

  test("12b. produto com imagem 404 e logo em timeout → logo, no-store", async () => {
    const {call} = makeHandler({fetchImpl: scriptedFetch({[NATHY_LOGO]: [{hang: true}]}), timeouts: {imageMs: 30}});
    const res = await call("/loja/nathy-pratas-e-folheados?prod=imagem-quebrada");
    assert.equal(prop(res.body, "og:image"), NATHY_LOGO);
    assert.equal(prop(res.body, "twitter:card"), "summary");
    assert.equal(res.headers["cache-control"], "no-store");
  });

  test("13. isolamento: timeout da Nathy não afeta nem contamina outra loja", async () => {
    const {call} = makeHandler({
      fetchImpl: scriptedFetch({[NATHY_LOGO]: [{hang: true}], [OUTRA_LOGO]: [{status: 200, type: "image/webp"}]}),
      timeouts: {imageMs: 30},
    });
    const a = await call("/loja/nathy-pratas-e-folheados");
    const b = await call("/loja/outra-loja");
    assert.equal(prop(a.body, "og:image"), NATHY_LOGO);
    assert.equal(a.headers["cache-control"], "no-store");
    assert.equal(prop(b.body, "og:image"), OUTRA_LOGO);
    assert.equal(b.headers["cache-control"], "public, max-age=300, s-maxage=300");
    assert.ok(!a.body.includes(OUTRA_LOGO));
    assert.ok(!b.body.includes(NATHY_LOGO));
  });

  test("14. URL fora da allowlist nunca é buscada nem publicada, mesmo com Storage indisponível", async () => {
    const data = baseData();
    data.configs["outra-loja"] = {nomeLoja: "Outra Loja", logoUrl: EVIL_LOGO};
    const hangAll = scriptedFetch({[NATHY_LOGO]: [{hang: true}], [EVIL_LOGO]: [{hang: true}]});
    const {call} = makeHandler({fetchImpl: hangAll, repo: makeRepo(data), timeouts: {imageMs: 30}});
    const a = await call("/loja/outra-loja");
    assert.equal(prop(a.body, "og:image"), NEUTRAL_IMAGE_URL);
    assert.equal(a.headers["cache-control"], "public, max-age=300, s-maxage=300");
    const b = await call("/loja/nathy-pratas-e-folheados?prod=imagem-externa");
    assert.equal(prop(b.body, "og:image"), NATHY_LOGO);
    for (const html of [a.body, b.body]) assert.ok(!html.includes("evil.example"));
    assert.equal(hangAll.count(EVIL_LOGO), 0);
    assert.ok(!hangAll.urls().some((u) => u.includes("evil.example")));
  });

  test("orçamento: verificação limitada ao que sobra após o Firestore", async () => {
    const {call, logs} = makeHandler({
      fetchImpl: scriptedFetch({[NATHY_LOGO]: [{hang: true}]}),
      repo: makeRepo(baseData(), {delayMs: 40}),
      timeouts: {dataMs: 1000, imageMs: 1000, metaBudgetMs: 250},
    });
    const t0 = Date.now();
    const res = await call("/loja/nathy-pratas-e-folheados");
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 600, `elapsed ${elapsed}ms`);
    assert.equal(prop(res.body, "og:image"), NATHY_LOGO);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(logs[0][1].reason, "timeout");
  });

  test("orçamento esgotado pelo Firestore → sem abrir ligação, transitório", async () => {
    const fetchImpl = scriptedFetch({[NATHY_LOGO]: [PNG_OK]});
    const {call, logs} = makeHandler({
      fetchImpl,
      repo: makeRepo(baseData(), {delayMs: 150}),
      timeouts: {dataMs: 1000, imageMs: 1000, metaBudgetMs: 250},
    });
    const res = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(fetchImpl.count(NATHY_LOGO), 0);
    assert.equal(prop(res.body, "og:image"), NATHY_LOGO);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.deepEqual(logs, [["[catalogSocialMeta] image_probe_transient", {kind: "logo", reason: "budget"}]]);
  });

  test("Firestore acima de dataMs continua a devolver shell com cache curto (sem regressão)", async () => {
    const {call} = makeHandler({
      fetchImpl: scriptedFetch({}),
      repo: makeRepo(baseData(), {delayMs: 200}),
      timeouts: {dataMs: 50},
    });
    const res = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(res.body, SHELL);
    assert.equal(res.headers["cache-control"], "public, max-age=30, s-maxage=30");
  });
});

// ---------------------------------------------------------------------------
// Preço público do produto na descrição
// ---------------------------------------------------------------------------

const NOW = Date.UTC(2026, 10, 1, 12, 0, 0);
const ts = (ms) => ({toMillis: () => ms});
const DAY = 86_400_000;

function priceData(produtos, outros = {}) {
  const data = baseData();
  Object.assign(data.produtos["nathy-pratas-e-folheados"], produtos);
  Object.assign(data.produtos["outra-loja"], outros);
  return data;
}

const P = (extra) => ({ativo: true, estoque: 2, nome: "Anel Teste", descricao_curta: "Anel delicado", imagem_principal: ANEL_IMG, ...extra});

async function priceRun(id, produtos, {store = "nathy-pratas-e-folheados", outros} = {}) {
  const {call} = makeHandler({fetchImpl: makeFetch(), repo: makeRepo(priceData(produtos, outros)), now: () => NOW});
  const res = await call(`/loja/${store}?prod=${id}`);
  return res;
}

describe("20. preço do produto na descrição", () => {
  test("1. preço normal → 'R$ XX,XX — descrição' em og/twitter/description", async () => {
    const res = await priceRun("p", {p: P({preco: 52.9})});
    assert.equal(title(res.body), "Anel Teste | Nathy Pratas e Folheados");
    assert.equal(prop(res.body, "og:description"), "R$ 52,90 — Anel delicado");
    assert.equal(prop(res.body, "twitter:description"), "R$ 52,90 — Anel delicado");
    assert.equal(prop(res.body, "description"), "R$ 52,90 — Anel delicado");
    assert.equal(res.headers["cache-control"], "public, max-age=300, s-maxage=300");
  });

  test("1b. ordem de campos da vitrine: preco → preco_venda → price → precoFinal; string decimal aceite", async () => {
    const at = (m) => resolveStorefrontPrice(m, NOW).text;
    assert.equal(at({preco: "52.9"}), "R$ 52,90");
    assert.equal(at({preco_venda: 40}), "R$ 40,00");
    assert.equal(at({price: " 33.5 "}), "R$ 33,50");
    assert.equal(at({precoFinal: 21}), "R$ 21,00");
    assert.equal(at({preco: 10, preco_venda: 99}), "R$ 10,00");
    assert.equal(at({preco: 0, preco_venda: 99}), null, "preco 0 não cai para preco_venda (?? do Dart)");
  });

  test("1c. sem descrição → preço + texto padrão", async () => {
    const res = await priceRun("p", {p: P({preco: 52.9, descricao_curta: undefined})});
    assert.equal(prop(res.body, "og:description"), "R$ 52,90 — Confira Anel Teste em Nathy Pratas e Folheados.");
  });

  test("2. promoção ativa (percentual e valor) usa o preço promocional", async () => {
    const pct = await priceRun("p", {p: P({preco: 100, emPromocao: true, percentualPromo: 10})});
    assert.equal(prop(pct.body, "og:description"), "R$ 90,00 — Anel delicado");
    const val = await priceRun("p", {p: P({preco: 100, emPromocao: true, valorPromo: 15})});
    assert.equal(prop(val.body, "og:description"), "R$ 85,00 — Anel delicado");
    const janela = await priceRun("p", {
      p: P({preco: 100, emPromocao: true, percentualPromo: 20, dataInicioPromo: ts(NOW - DAY), dataFimPromo: ts(NOW + DAY)}),
    });
    assert.equal(prop(janela.body, "og:description"), "R$ 80,00 — Anel delicado");
  });

  test("2b. promoção fora do período, desligada ou com valor não numérico → preço cheio", () => {
    const at = (m) => resolveStorefrontPrice(m, NOW).text;
    assert.equal(at({preco: 100, emPromocao: true, percentualPromo: 10, dataFimPromo: ts(NOW - 1)}), "R$ 100,00");
    assert.equal(at({preco: 100, emPromocao: true, percentualPromo: 10, dataInicioPromo: ts(NOW + 1)}), "R$ 100,00");
    assert.equal(at({preco: 100, emPromocao: false, percentualPromo: 10}), "R$ 100,00");
    assert.equal(at({preco: 100, emPromocao: "true", percentualPromo: 10}), "R$ 100,00");
    assert.equal(at({preco: 100, emPromocao: true, percentualPromo: "10"}), "R$ 100,00");
    assert.equal(at({preco: 100, emPromocao: true, percentualPromo: 10, dataFimPromo: "2020-01-01"}), "R$ 90,00");
    assert.equal(at({preco: 100, emPromocao: true, percentualPromo: 10, valorPromo: 50}), "R$ 90,00");
    assert.equal(at({preco: 100, emPromocao: true, percentualPromo: 100}), null, "promo de 100% → R$ 0,00 não é anunciado");
  });

  test("3. variações com preços diferentes → faixa igual à do card", async () => {
    const res = await priceRun("p", {p: P({preco: 49.9, precoPorTamanho: {P: 49.9, M: "59.9", G: 0, X: "abc"}})});
    assert.equal(prop(res.body, "og:description"), "R$ 49,90 a R$ 59,90 — Anel delicado");
    const at = (m) => resolveStorefrontPrice(m, NOW);
    assert.deepEqual(at({preco: 50, priceMin: 45, priceMax: 60}), {text: "R$ 45,00 a R$ 60,00", kind: "range"});
    assert.deepEqual(at({preco: 50, priceMin: 60, priceMax: 45}), {text: "R$ 45,00 a R$ 60,00", kind: "range"});
    assert.equal(at({preco: 50, priceMin: 45}).text, "R$ 50,00", "priceMin sem priceMax é ignorado");
    assert.equal(at({preco: 50, precoPorTamanho: {P: 50, M: 50}}).text, "R$ 50,00");
    assert.equal(at({preco: 50, precoPorTamanho: {P: 70}, priceMin: 10, priceMax: 90}).reason, "size_price_mismatch");
  });

  test("3b. variações ambíguas → sem preço (nunca um valor único potencialmente errado)", () => {
    const at = (m) => resolveStorefrontPrice(m, NOW);
    assert.equal(at({preco: 50, precoPorTamanho: {P: 60, M: 60}}).reason, "size_price_mismatch");
    assert.equal(
      at({preco: 50, emPromocao: true, percentualPromo: 10, precoPorTamanho: {P: 50, M: 70}}).reason,
      "size_price_with_promo",
    );
    assert.equal(at({preco: 50, emPromocao: true, valorPromo: 5, precoPorTamanho: {P: 50}}).reason, "size_price_with_promo");
    assert.equal(
      at({preco: 50, emPromocao: true, percentualPromo: 10, dataFimPromo: ts(NOW - 1), precoPorTamanho: {P: 50, M: 70}}).text,
      "R$ 50,00 a R$ 70,00",
      "promo expirada não bloqueia a faixa",
    );
  });

  test("3c. combo com preço pela soma dos itens → sem preço; combo com preço próprio → preço", () => {
    const at = (m) => resolveStorefrontPrice(m, NOW);
    const itens = [{nome: "Anel"}, {nome: "Brinco"}];
    assert.equal(at({preco: 0, itensCombo: itens}).reason, "combo_sum");
    assert.equal(at({preco: 80, itensCombo: itens, precoComboCalcularPelaSoma: true}).reason, "combo_sum");
    assert.equal(at({preco: 80, itensCombo: itens, precoComboUsarSomaItens: true}).reason, "combo_sum");
    assert.equal(at({preco: 80, itensCombo: itens}).text, "R$ 80,00");
    assert.equal(at({preco: 80, itensCombo: [{}], precoComboCalcularPelaSoma: true}).text, "R$ 80,00", "itens sem nome não contam");
  });

  test("4. sem preço válido → descrição sem preço", async () => {
    for (const extra of [{}, {preco: 0}, {preco: -5}, {preco: "abc"}, {preco: "0x10"}, {preco: NaN}, {preco: Infinity}, {preco: null}, {preco: true}, {preco: 0.004}]) {
      const res = await priceRun("p", {p: P(extra)});
      assert.equal(prop(res.body, "og:description"), "Anel delicado", JSON.stringify(extra));
      assert.ok(!res.body.includes("R$"), JSON.stringify(extra));
    }
  });

  test("5. formatação brasileira igual à vitrine (_fmt2)", () => {
    assert.equal(formatStorefrontPrice(52.9), "R$ 52,90");
    assert.equal(formatStorefrontPrice(10), "R$ 10,00");
    assert.equal(formatStorefrontPrice(0.1 + 0.2), "R$ 0,30");
    assert.equal(formatStorefrontPrice(1234.5), "R$ 1234,50");
    assert.equal(formatStorefrontPrice(99.999), "R$ 100,00");
  });

  test("6. descrição longa: preço preservado no início, total limitado a 200", async () => {
    const longa = "Prata 925 ".repeat(60);
    const res = await priceRun("p", {p: P({preco: 52.9, descricao_curta: longa})});
    const d = prop(res.body, "og:description");
    assert.ok(d.startsWith("R$ 52,90 — Prata 925"));
    assert.ok(Array.from(d).length <= 200);
    assert.ok(d.endsWith("…"));
  });

  test("7. produto oculto com preço → prévia da loja, preço não aparece", async () => {
    const res = await priceRun("p", {p: P({preco: 77.7, ocultar_catalogo: true})});
    assert.equal(title(res.body), "Nathy Pratas e Folheados | Catálogo online");
    assert.ok(!res.body.includes("77,70") && !res.body.includes("77.7"));
  });

  test("8. produto sem estoque com preço → prévia da loja, preço não aparece", async () => {
    const res = await priceRun("p", {p: P({preco: 66.6, estoque: 0})});
    assert.equal(title(res.body), "Nathy Pratas e Folheados | Catálogo online");
    assert.ok(!res.body.includes("66,60"));
  });

  test("9. isolamento: mesmo slug em duas lojas, cada uma com o seu preço", async () => {
    const produtos = {mesmo: P({slug: "anel-igual", preco: 52.9})};
    const outros = {mesmo2: {ativo: true, estoque: 1, slug: "anel-igual", nome: "Anel Outra", preco: 199.9}};
    const a = await priceRun("anel-igual", produtos, {outros});
    const b = await priceRun("anel-igual", produtos, {outros, store: "outra-loja"});
    assert.equal(prop(a.body, "og:description"), "R$ 52,90 — Anel delicado");
    assert.equal(prop(b.body, "og:description"), "R$ 199,90 — Confira Anel Outra em Outra Loja.");
    assert.ok(!a.body.includes("199,90"));
    assert.ok(!b.body.includes("52,90"));
  });

  test("10. imagem principal do produto preservada", async () => {
    const res = await priceRun("p", {p: P({preco: 52.9})});
    assert.equal(prop(res.body, "og:image"), ANEL_IMG);
    assert.equal(prop(res.body, "twitter:card"), "summary_large_image");
    assert.equal(prop(res.body, "og:type"), "product");
  });

  test("11. metadados da loja e resto do HTML preservados (sem preço na prévia da loja)", async () => {
    const {call} = makeHandler({fetchImpl: makeFetch(), repo: makeRepo(priceData({p: P({preco: 52.9})})), now: () => NOW});
    const loja = await call("/loja/nathy-pratas-e-folheados");
    assert.equal(prop(loja.body, "og:description"), "Pratas e folheados com garantia");
    assert.equal(prop(loja.body, "og:image"), NATHY_LOGO);
    assert.ok(!loja.body.includes("R$"));
    const prod = await call("/loja/nathy-pratas-e-folheados?prod=p");
    assertShellPreserved(prod.body);
    assert.equal(prop(prod.body, "og:url"), `https://${APP}/loja/nathy-pratas-e-folheados?prod=p`);
  });

  test("12. preços internos/administrativos nunca são lidos nem expostos", async () => {
    const res = await priceRun("p", {
      p: P({preco: 52.9, custo: 12.5, preco_custo: 10, precoCusto: 9.01, precoAtacado: 30.03, margem: 44.04, valorCompra: 7.07}),
    });
    assert.equal(prop(res.body, "og:description"), "R$ 52,90 — Anel delicado");
    for (const v of ["12,50", "12.5", "10,00", "9,01", "30,03", "44,04", "7,07"]) assert.ok(!res.body.includes(v), v);
    for (const f of ["custo", "preco_custo", "precoCusto", "precoAtacado", "margem", "valorCompra"]) {
      assert.ok(!PRODUCT_FIELDS.includes(f), f);
    }
  });

  test("12b. HTML do preço/descrição escapado", async () => {
    const res = await priceRun("p", {p: P({preco: 10, descricao_curta: "<b>\"x\"</b> & y"})});
    assert.ok(metaBlock(res.body).includes("R$ 10,00 — &lt;b&gt;&quot;x&quot;&lt;/b&gt; &amp; y"));
  });

  test("13. regressão: imagem transitória mantém preço e no-store", async () => {
    const {call} = makeHandler({
      fetchImpl: scriptedFetch({[ANEL_IMG]: [{hang: true}]}),
      repo: makeRepo(priceData({p: P({preco: 52.9})})),
      now: () => NOW,
      timeouts: {imageMs: 30},
    });
    const res = await call("/loja/nathy-pratas-e-folheados?prod=p");
    assert.equal(prop(res.body, "og:description"), "R$ 52,90 — Anel delicado");
    assert.equal(prop(res.body, "og:image"), ANEL_IMG);
    assert.equal(res.headers["cache-control"], "no-store");
  });
});
