import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:master_palm/services/shipping_export_service.dart';
import 'package:master_palm/widgets/shipping_export_panel.dart';

Map<String, dynamic> _order({
  String status = 'confirmado',
  String? exportStatus = 'failed',
  String provider = 'melhor_envio',
  String? shipmentId,
  String? errorCode = 'PROVIDER_VALIDATION_FAILED',
}) =>
    {
      'id': 'pedido-1',
      'status': status,
      'frete': {'plataforma': provider, 'nome': 'Mini Envios', 'valor': 12.5},
      'shipping': {
        'provider': provider,
        'export': {
          if (exportStatus != null) 'status': exportStatus,
          if (errorCode != null) 'lastErrorCode': errorCode,
          if (shipmentId != null) 'providerShipmentId': shipmentId,
        },
      },
    };

final _retryButton = find.byKey(const Key('shipping-retry-button'));

Future<void> _pump(
  WidgetTester tester,
  Map<String, dynamic> order, {
  bool canManage = true,
  ShippingExportRetry? onRetry,
  ShippingOrderReload? onReload,
}) {
  return tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: SingleChildScrollView(
          child: ShippingExportPanel(
            orderData: order,
            canManage: canManage,
            onRetry: onRetry ?? ({resolution}) async => {'ok': false},
            onReload: onReload,
          ),
        ),
      ),
    ),
  );
}

void main() {
  group('visibilidade de "Tentar novamente"', () {
    testWidgets('failed → botão aparece com texto amigável', (tester) async {
      await _pump(tester, _order());
      expect(_retryButton, findsOneWidget);
      expect(find.text('Tentar novamente'), findsOneWidget);
      expect(find.text('Não foi possível enviar o frete ao Melhor Envio.'), findsOneWidget);
    });

    testWidgets('ME failed → botão aparece; SF failed → botão NÃO aparece nesta release', (tester) async {
      await _pump(tester, _order(provider: 'melhor_envio'));
      expect(_retryButton, findsOneWidget);
      await _pump(tester, _order(provider: 'superfrete', errorCode: 'PROVIDER_EXPORT_CONTRACT_NOT_VERIFIED'));
      await tester.pumpAndSettle();
      expect(_retryButton, findsNothing);
      expect(find.text('Não foi possível enviar o frete à SuperFrete.'), findsOneWidget);
      expect(find.textContaining('em homologação'), findsOneWidget);
    });

    testWidgets('SF unknown → sem reenvio; só conferir/confirmar carrinho', (tester) async {
      await _pump(tester, _order(provider: 'superfrete', exportStatus: 'unknown', errorCode: null));
      expect(_retryButton, findsNothing);
      expect(find.text('Não está no carrinho — enviar'), findsNothing);
      expect(find.text('Já está no carrinho'), findsOneWidget);
    });

    testWidgets('exported → botão não aparece', (tester) async {
      await _pump(tester, _order(exportStatus: 'exported', errorCode: null));
      expect(_retryButton, findsNothing);
      expect(find.text('Enviado ao Melhor Envio'), findsOneWidget);
    });

    testWidgets('unknown → sem retry simples; orienta conferir o carrinho', (tester) async {
      await _pump(tester, _order(exportStatus: 'unknown', errorCode: null));
      expect(_retryButton, findsNothing);
      expect(find.textContaining('Verifique o carrinho antes de tentar novamente.'), findsOneWidget);
      expect(find.text('Já está no carrinho'), findsOneWidget);
      expect(find.text('Não está no carrinho — enviar'), findsOneWidget);
    });

    testWidgets('providerShipmentId presente → botão não aparece', (tester) async {
      await _pump(tester, _order(shipmentId: 'me-cart-1'));
      expect(_retryButton, findsNothing);
    });

    testWidgets('pedido não confirmado → botão não aparece', (tester) async {
      await _pump(tester, _order(status: 'pendente'));
      expect(_retryButton, findsNothing);
    });

    testWidgets('usuário sem permissão → botão não aparece', (tester) async {
      await _pump(tester, _order(), canManage: false);
      expect(_retryButton, findsNothing);
      await _pump(tester, _order(exportStatus: 'unknown'), canManage: false);
      expect(find.text('Já está no carrinho'), findsNothing);
    });

    testWidgets('auto-export=false + failed → botão APARECE (flag não é lida)', (tester) async {
      final order = _order()
        ..['automation'] = {'shippingAutoExportMelhorEnvio': false};
      await _pump(tester, order);
      expect(_retryButton, findsOneWidget);
      for (final path in [
        'lib/widgets/shipping_export_panel.dart',
        'lib/services/shipping_export_service.dart',
      ]) {
        expect(File(path).readAsStringSync().contains('shippingAutoExport'), isFalse, reason: path);
      }
    });
  });

  group('idempotência no cliente', () {
    testWidgets('1 toque → 1 chamada; durante a chamada botão desabilitado com progresso', (tester) async {
      var calls = 0;
      final done = Completer<Map<String, dynamic>>();
      await _pump(tester, _order(), onRetry: ({resolution}) {
        calls++;
        expect(resolution, isNull);
        return done.future;
      });
      await tester.tap(_retryButton);
      await tester.pump();
      expect(calls, 1);
      expect(find.text('Enviando...'), findsOneWidget);
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      expect(tester.widget<OutlinedButton>(_retryButton).onPressed, isNull);
      await tester.tap(_retryButton, warnIfMissed: false);
      await tester.pump();
      expect(calls, 1);

      done.complete({'ok': true, 'status': 'exported', 'errorCode': null});
      await tester.pumpAndSettle();
      expect(calls, 1);
      expect(_retryButton, findsNothing);
      expect(find.text('Enviado ao Melhor Envio'), findsOneWidget);
    });

    testWidgets('duplo toque não gera 2 chamadas', (tester) async {
      var calls = 0;
      final done = Completer<Map<String, dynamic>>();
      await _pump(tester, _order(), onRetry: ({resolution}) {
        calls++;
        return done.future;
      });
      await tester.tap(_retryButton);
      await tester.tap(_retryButton, warnIfMissed: false);
      await tester.pump();
      expect(calls, 1);
      done.complete({'ok': false, 'status': 'failed', 'errorCode': 'PROVIDER_VALIDATION_FAILED'});
      await tester.pumpAndSettle();
      expect(calls, 1);
    });

    testWidgets('reconstruir o widget não dispara retry', (tester) async {
      var calls = 0;
      Future<Map<String, dynamic>> onRetry({ShippingExportResolution? resolution}) async {
        calls++;
        return {'ok': true, 'status': 'exported'};
      }
      await _pump(tester, _order(), onRetry: onRetry);
      await _pump(tester, _order(), onRetry: onRetry);
      await tester.pumpAndSettle();
      expect(calls, 0);
    });
  });

  group('resultado do servidor', () {
    testWidgets('novo failed mostra o erro seguro retornado pelo servidor', (tester) async {
      await _pump(tester, _order(), onRetry: ({resolution}) async => {
            'ok': false,
            'status': 'failed',
            'errorCode': 'SENDER_IDENTITY_AMBIGUOUS',
          });
      await tester.tap(_retryButton);
      await tester.pumpAndSettle();
      expect(find.textContaining('Escolha o tipo do remetente em Fretes e Cupons'), findsOneWidget);
      expect(_retryButton, findsOneWidget);
    });

    testWidgets('resposta não chegou e releitura falhou → sem retry, orienta reabrir', (tester) async {
      var calls = 0;
      var reloads = 0;
      await _pump(
        tester,
        _order(),
        onRetry: ({resolution}) async {
          calls++;
          return {'ok': false, 'uncertain': true, 'message': ShippingExportService.unconfirmedResultMessage};
        },
        onReload: () async {
          reloads++;
          return null;
        },
      );
      await tester.tap(_retryButton);
      await tester.pumpAndSettle();
      expect(calls, 1);
      expect(reloads, 1);
      expect(_retryButton, findsNothing);
      expect(find.text(ShippingExportService.unconfirmedResultMessage), findsOneWidget);
    });

    testWidgets('resposta não chegou → usa o status relido do servidor', (tester) async {
      await _pump(
        tester,
        _order(),
        onRetry: ({resolution}) async => {'ok': false, 'uncertain': true},
        onReload: () async => _order(exportStatus: 'exported', errorCode: null, shipmentId: 'me-cart-1'),
      );
      await tester.tap(_retryButton);
      await tester.pumpAndSettle();
      expect(_retryButton, findsNothing);
      expect(find.text('Enviado ao Melhor Envio'), findsOneWidget);
    });

    testWidgets('recusa definitiva sem status mostra a mensagem e relê o pedido', (tester) async {
      var reloads = 0;
      await _pump(
        tester,
        _order(),
        onRetry: ({resolution}) async => {'ok': false, 'message': 'Este frete não está aguardando nova tentativa.'},
        onReload: () async {
          reloads++;
          return _order(exportStatus: 'exporting', errorCode: null);
        },
      );
      await tester.tap(_retryButton);
      await tester.pumpAndSettle();
      expect(reloads, 1);
      expect(find.text('Este frete não está aguardando nova tentativa.'), findsOneWidget);
      expect(_retryButton, findsNothing);
    });
  });

  group('regra pura', () {
    test('showRetry exige falha, sem ID do provedor, confirmado, provedor e permissão', () {
      bool show({
        bool canManage = true,
        String orderStatus = 'confirmado',
        String provider = 'melhor_envio',
        String? exportStatus = 'failed',
        String? shipmentId,
      }) =>
          ShippingExportService.showRetry(
            canManage: canManage,
            orderStatus: orderStatus,
            provider: provider,
            exportStatus: exportStatus,
            shipmentId: shipmentId,
          );
      expect(show(), isTrue);
      expect(show(orderStatus: ' Confirmado '), isTrue);
      expect(show(canManage: false), isFalse);
      expect(show(orderStatus: 'pendente'), isFalse);
      expect(show(orderStatus: 'cancelado'), isFalse);
      expect(show(provider: 'manual'), isFalse);
      expect(show(provider: 'superfrete'), isFalse);
      expect(show(provider: ' Melhor_Envio '), isTrue);
      expect(show(exportStatus: 'unknown'), isFalse);
      expect(show(exportStatus: 'exported'), isFalse);
      expect(show(exportStatus: null), isFalse);
      expect(show(shipmentId: 'x'), isFalse);
    });

    test('aviso no card só para falha ou incerto', () {
      expect(
        ShippingExportService.cardAttentionText('failed', provider: 'melhor_envio'),
        'Frete não enviado ao Melhor Envio. Toque em Ver para tentar novamente.',
      );
      expect(
        ShippingExportService.cardAttentionText('failed', provider: 'superfrete'),
        'Frete não enviado à SuperFrete. Toque em Ver para detalhes.',
      );
      expect(ShippingExportService.cardAttentionText('unknown', provider: 'melhor_envio'), contains('não confirmado'));
      expect(ShippingExportService.cardAttentionText('exported', provider: 'melhor_envio'), isNull);
      expect(ShippingExportService.cardAttentionText(null), isNull);
    });
  });

  group('pre_pedidos_screen usa o painel', () {
    test('retry só via retryShippingExport, permissão da tela e aviso no card', () {
      final screen = File('lib/screens/pre_pedidos_screen.dart').readAsStringSync();
      expect(screen, contains('ShippingExportPanel('));
      expect(screen, contains('canManage: _podeGerenciarEnvio'));
      expect(screen, contains('ShippingExportService.retryExport('));
      expect(screen, contains('_buildCardEnvioAviso(prePedido)'));
      expect(screen.contains('_buildShippingExportSection'), isFalse);
      final panel = File('lib/widgets/shipping_export_panel.dart').readAsStringSync();
      expect(panel.contains('httpsCallable'), isFalse);
      expect(panel.contains('FirebaseFirestore'), isFalse);
      expect(panel.contains('Timer'), isFalse, reason: 'sem retry automático');
    });
  });
}
