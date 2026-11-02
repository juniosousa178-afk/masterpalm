import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:master_palm/catalog/catalog_initial_web_route.dart';
import 'package:master_palm/config/app_urls.dart';
import 'package:master_palm/services/catalog_public_url_service.dart';
import 'package:master_palm/services/catalog_share_service.dart';

const _nathyDomain = 'catalogo.nathypratasefolheados.com.br';
const _nathyId = 'nathy-pratas-e-folheados';

Map<String, Map<String, dynamic>> _domains() => {
      _nathyDomain: {
        'status': 'active',
        'verified': true,
        'lojaId': _nathyId,
      },
      'catalogo.pendente.com.br': {
        'status': 'active',
        'verified': false,
        'lojaId': 'loja-pendente',
      },
      'catalogo.status-pt.com.br': {
        'status': 'ativo',
        'verified': true,
        'lojaId': 'loja-pt',
      },
    };

void main() {
  late List<String> lookups;

  setUp(() {
    lookups = [];
    CatalogPublicUrlService.resetShareDomainCacheForTesting();
    final domains = _domains();
    CatalogPublicUrlService.catalogDomainDocLookup = (docId) async {
      lookups.add(docId);
      if (docId == 'catalogo.sem-permissao.com.br') {
        throw StateError('permission-denied');
      }
      return domains[docId];
    };
  });

  group('montarUrlCompartilhamento', () {
    test('domínio verificado → https://{dominio}/loja/{slug}', () {
      expect(
        CatalogPublicUrlService.montarUrlCompartilhamento(
          lojaId: _nathyId,
          dominioVerificado: _nathyDomain,
        ),
        'https://$_nathyDomain/loja/$_nathyId',
      );
      expect(
        CatalogPublicUrlService.montarUrlCompartilhamento(
          lojaId: 'id-interno',
          slug: 'minha-marca',
          dominioVerificado: _nathyDomain,
        ),
        'https://$_nathyDomain/loja/minha-marca',
      );
    });

    test('sem domínio verificado → link da plataforma', () {
      expect(
        CatalogPublicUrlService.montarUrlCompartilhamento(lojaId: _nathyId),
        'https://app.mastepalm.com.br/loja/$_nathyId',
      );
      expect(
        CatalogPublicUrlService.montarUrlCompartilhamento(
          lojaId: 'id-interno',
          slug: 'minha-marca',
        ),
        'https://app.mastepalm.com.br/loja/minha-marca',
      );
    });

    test('placeholder no slug cai no link da plataforma com o id', () {
      expect(
        CatalogPublicUrlService.montarUrlCompartilhamento(
          lojaId: 'id-interno',
          slug: 'minha-loja',
          dominioVerificado: _nathyDomain,
        ),
        'https://app.mastepalm.com.br/loja/id-interno',
      );
    });

    test('produto e parâmetros de partilha', () {
      final base = CatalogPublicUrlService.montarUrlCompartilhamento(
        lojaId: _nathyId,
        dominioVerificado: _nathyDomain,
      );
      final url = CatalogShareService.buildUrlWithParams(
        base,
        ref: 'vend1',
        prod: 'anel-prata-925',
      );
      final uri = Uri.parse(url);
      expect(uri.host, _nathyDomain);
      expect(uri.path, '/loja/$_nathyId');
      expect(uri.queryParameters['prod'], 'anel-prata-925');
      expect(uri.queryParameters['ref'], 'vend1');
    });
  });

  test('link de partilha no domínio próprio abre a vitrine pelo path', () {
    final url = CatalogShareService.buildUrlWithParams(
      CatalogPublicUrlService.montarUrlCompartilhamento(
        lojaId: _nathyId,
        dominioVerificado: _nathyDomain,
      ),
      prod: 'anel-prata-925',
    );
    final d = CatalogRouteDecision.fromUri(
      Uri.parse(url),
      isDefaultAppOrCatalogHostingHost: AppUrls.isDefaultMasterPalmCatalogHost,
      isPublicMarketingHost: AppUrls.isPublicMarketingHost,
      customDomainMappingResolved: null,
    );
    expect(d.kind, CatalogInitialRouteKind.publicCatalogByLojaPath);
    expect(d.extractedSlugOrId, _nathyId);
  });

  group('montarUrlCatalogoPublico (navegação) não muda', () {
    test('domínio ativo na config continua a raiz do domínio', () {
      expect(
        CatalogPublicUrlService.montarUrlCatalogoPublico(
          lojaConfig: const {
            'dominioCatalogo': _nathyDomain,
            'dominioStatus': 'ativo',
          },
          lojaId: _nathyId,
        ),
        'https://$_nathyDomain',
      );
      expect(
        CatalogPublicUrlService.montarUrlCatalogoPublico(
          lojaConfig: const {
            'dominioCatalogo': _nathyDomain,
            'dominioStatus': 'solicitado',
          },
          lojaId: _nathyId,
        ),
        'https://app.mastepalm.com.br/loja/$_nathyId',
      );
    });
  });

  group('verificarDominioCompartilhamento', () {
    test('ativo + verificado + mesma loja (config ainda "solicitado")',
        () async {
      final host = await CatalogPublicUrlService.verificarDominioCompartilhamento(
        const {
          'dominioCatalogo': 'https://$_nathyDomain/',
          'dominioStatus': 'solicitado',
        },
        lojaId: _nathyId,
      );
      expect(host, _nathyDomain);
    });

    test('apex na config resolve para catalogo.{apex}', () async {
      final host = await CatalogPublicUrlService.verificarDominioCompartilhamento(
        const {'dominioCatalogo': 'www.nathypratasefolheados.com.br'},
        lojaId: _nathyId,
      );
      expect(host, _nathyDomain);
      expect(lookups, ['nathypratasefolheados.com.br', _nathyDomain]);
    });

    test('domínio de outra loja → null (isolamento)', () async {
      final host = await CatalogPublicUrlService.verificarDominioCompartilhamento(
        const {'dominioCatalogo': _nathyDomain},
        lojaId: 'outra-loja',
      );
      expect(host, isNull);
    });

    test('slug da loja também identifica o dono', () async {
      final host = await CatalogPublicUrlService.verificarDominioCompartilhamento(
        const {'dominioCatalogo': _nathyDomain},
        lojaId: 'id-interno',
        slug: _nathyId,
      );
      expect(host, _nathyDomain);
    });

    test('não verificado, status fora de "active", inexistente ou sem permissão → null',
        () async {
      for (final entry in const {
        'catalogo.pendente.com.br': 'loja-pendente',
        'catalogo.status-pt.com.br': 'loja-pt',
        'catalogo.inexistente.com.br': 'loja-x',
        'catalogo.sem-permissao.com.br': 'loja-y',
      }.entries) {
        final host =
            await CatalogPublicUrlService.verificarDominioCompartilhamento(
          {'dominioCatalogo': entry.key},
          lojaId: entry.value,
        );
        expect(host, isNull, reason: entry.key);
      }
    });

    test('sem domínio na config → null sem consultar Firestore', () async {
      final host = await CatalogPublicUrlService.verificarDominioCompartilhamento(
        const {'dominioStatus': 'ativo'},
        lojaId: _nathyId,
      );
      expect(host, isNull);
      expect(lookups, isEmpty);
    });

    test('resultado fica em cache por loja/host', () async {
      const cfg = {'dominioCatalogo': _nathyDomain};
      await CatalogPublicUrlService.verificarDominioCompartilhamento(cfg,
          lojaId: _nathyId);
      await CatalogPublicUrlService.verificarDominioCompartilhamento(cfg,
          lojaId: _nathyId);
      expect(lookups, [_nathyDomain]);
    });
  });

  group('marcador s=1 dos links de partilha do catálogo', () {
    String marked(String url) => CatalogShareService.withCatalogShareMarker(url);

    Future<String> shareUrlFor(Map<String, dynamic> cfg, String lojaId) async {
      final host = await CatalogPublicUrlService.verificarDominioCompartilhamento(
        cfg,
        lojaId: lojaId,
      );
      return CatalogPublicUrlService.montarUrlCompartilhamento(
        lojaId: lojaId,
        dominioVerificado: host,
      );
    }

    test('domínio próprio verificado', () async {
      final base =
          await shareUrlFor(const {'dominioCatalogo': _nathyDomain}, _nathyId);
      expect(marked(base), 'https://$_nathyDomain/loja/$_nathyId?s=1');
    });

    test('loja sem domínio próprio', () async {
      final base = await shareUrlFor(const {}, 'mirjoias');
      expect(marked(base), 'https://app.mastepalm.com.br/loja/mirjoias?s=1');
    });

    test('domínio pendente usa o link da plataforma', () async {
      final base = await shareUrlFor(
        const {
          'dominioCatalogo': 'catalogo.pendente.com.br',
          'dominioStatus': 'solicitado',
        },
        'loja-pendente',
      );
      expect(marked(base), 'https://app.mastepalm.com.br/loja/loja-pendente?s=1');
    });

    test('URL de navegação continua sem marcador', () {
      for (final cfg in const [
        <String, dynamic>{},
        {'dominioCatalogo': _nathyDomain, 'dominioStatus': 'ativo'},
        {'dominioCatalogo': _nathyDomain, 'dominioStatus': 'solicitado'},
      ]) {
        final nav = CatalogPublicUrlService.montarUrlCatalogoPublico(
          lojaConfig: cfg,
          lojaId: _nathyId,
        );
        expect(Uri.parse(nav).queryParameters, isEmpty, reason: '$cfg');
      }
    });

    test('link de produto não recebe o marcador', () {
      final base = CatalogPublicUrlService.montarUrlCompartilhamento(
        lojaId: _nathyId,
        dominioVerificado: _nathyDomain,
      );
      final prod = CatalogShareService.buildUrlWithParams(
        base,
        ref: 'vend1',
        prod: 'anel-prata-925',
      );
      expect(marked(prod), prod);
      const legado = 'https://app.mastepalm.com.br/loja/mirjoias?produto=abc';
      expect(marked(legado), legado);
    });

    test('preserva parâmetros existentes e a ordem', () {
      expect(
        marked('https://app.mastepalm.com.br/loja/mirjoias?ref=vend1&indicacao=c9'),
        'https://app.mastepalm.com.br/loja/mirjoias?ref=vend1&indicacao=c9&s=1',
      );
      expect(
        marked('https://$_nathyDomain/loja/$_nathyId?v=u1&t=tok&tid=tr1'),
        'https://$_nathyDomain/loja/$_nathyId?v=u1&t=tok&tid=tr1&s=1',
      );
      expect(
        marked('https://app.mastepalm.com.br/loja/mirjoias#topo'),
        'https://app.mastepalm.com.br/loja/mirjoias?s=1#topo',
      );
    });

    test('não duplica o marcador', () {
      const once = 'https://app.mastepalm.com.br/loja/mirjoias?ref=v1&s=1';
      expect(marked(once), once);
      expect(marked(marked('https://app.mastepalm.com.br/loja/mirjoias')),
          'https://app.mastepalm.com.br/loja/mirjoias?s=1');
      final fixed = Uri.parse(
          marked('https://app.mastepalm.com.br/loja/mirjoias?s=2&s=3&ref=v1'));
      expect(fixed.queryParametersAll['s'], ['1']);
      expect(fixed.queryParameters['ref'], 'v1');
    });

    test('vazio ou sem host fica como está', () {
      expect(marked(''), '');
      expect(marked('loja/mirjoias'), 'loja/mirjoias');
    });

    test('link marcado abre a vitrine pela rota /loja/{slug}', () {
      for (final url in [
        'https://$_nathyDomain/loja/$_nathyId?s=1',
        'https://app.mastepalm.com.br/loja/mirjoias?ref=v1&s=1',
      ]) {
        final d = CatalogRouteDecision.fromUri(
          Uri.parse(url),
          isDefaultAppOrCatalogHostingHost: AppUrls.isDefaultMasterPalmCatalogHost,
          isPublicMarketingHost: AppUrls.isPublicMarketingHost,
          customDomainMappingResolved: null,
        );
        expect(d.kind, CatalogInitialRouteKind.publicCatalogByLojaPath,
            reason: url);
        expect(d.extractedSlugOrId, Uri.parse(url).pathSegments[1], reason: url);
      }
    });

    test('isolamento: domínio de outra loja não entra no link', () async {
      final base = await shareUrlFor(
          const {'dominioCatalogo': _nathyDomain}, 'outra-loja');
      expect(marked(base), 'https://app.mastepalm.com.br/loja/outra-loja?s=1');
    });
  });

  group('tela inicial: botões do catálogo', () {
    final src = File('lib/screens/home_screen.dart')
        .readAsStringSync()
        .replaceAll('\r\n', '\n');

    test('"Copiar link do catálogo" usa a URL de partilha com marcador', () {
      expect(
        src,
        contains('await CatalogPublicUrlService.montarUrlCompartilhamentoAsync(\n'
            '            lidForCatalogUrl,'),
      );
      expect(src, contains('setState(() => _catalogShareUrl = url);'));
      final copy = src.indexOf("tooltip: 'Copiar link do catálogo'");
      final handler = src.substring(copy, src.indexOf('Clipboard.setData', copy));
      expect(handler, contains('CatalogShareService.withCatalogShareMarker('));
      expect(handler, contains('_catalogShareUrl ??'));
    });

    test('"Abrir catálogo online" continua na URL de navegação', () {
      expect(
        src,
        contains('final url = await CatalogPublicUrlService.montarUrlCatalogoPublicoAsync(\n'
            '            lidForCatalogUrl,'),
      );
      expect(src, contains('setState(() => _catalogOnlineUrl = url);'));
      expect(
        src,
        contains('final catalogUrl =\n'
            '        _catalogOnlineUrl ?? buildPublicCatalogUrl(_lojaSlugPublico);'),
      );
      final open = src.indexOf("'Abrir catálogo online'");
      final onTap = src.substring(
          src.indexOf('onTap: () async {', open), src.indexOf('launchUrl(uri', open));
      expect(onTap, contains('Uri.parse(catalogUrl)'));
      expect(onTap, isNot(contains('withCatalogShareMarker')));
    });
  });
}
