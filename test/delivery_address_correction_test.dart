import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:master_palm/core/delivery_address_quality.dart';
import 'package:master_palm/services/shipping_export_service.dart';
import 'package:master_palm/widgets/delivery_address_edit_dialog.dart';
import 'package:master_palm/widgets/shipping_export_panel.dart';

Map<String, dynamic> _order({
  String status = 'confirmado',
  String? exportStatus = 'failed',
  String provider = 'melhor_envio',
  String? errorCode = 'PROVIDER_VALIDATION_FAILED',
  bool? addressCorrectionRequired,
  String rua = 'Av Rio Branco',
}) =>
    {
      'id': 'pedido-1',
      'status': status,
      'cliente': {
        'endereco': {
          'rua': rua,
          'numero': '10',
          'complemento': '',
          'bairro': 'Centro',
          'cidade': 'Rio de Janeiro',
          'estado': 'RJ',
          'cep': '20040-020',
        },
      },
      'frete': {'plataforma': provider, 'nome': 'Mini Envios', 'valor': 12.5},
      'shipping': {
        'provider': provider,
        'export': {
          if (exportStatus != null) 'status': exportStatus,
          if (errorCode != null) 'lastErrorCode': errorCode,
          if (addressCorrectionRequired != null)
            'addressCorrectionRequired': addressCorrectionRequired,
        },
      },
    };

final _retryButton = find.byKey(const Key('shipping-retry-button'));
final _fixButton = find.byKey(const Key('shipping-fix-address-button'));
final _prompt = find.byKey(const Key('shipping-address-correction-prompt'));

Future<void> _pump(
  WidgetTester tester,
  Map<String, dynamic> order, {
  bool canManage = true,
  ShippingExportRetry? onRetry,
  ShippingOrderReload? onReload,
  DeliveryAddressSave? onSaveAddress,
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
            onSaveAddress:
                onSaveAddress ?? (address) async => {'ok': true, 'changedFields': <String>[]},
          ),
        ),
      ),
    ),
  );
}

Future<void> _fillStreet(WidgetTester tester, String value) async {
  await tester.enterText(find.byKey(const Key('delivery-address-street')), value);
  await tester.pump();
}

void main() {
  group('regra interna de endereço (checkout)', () {
    test('rua com 1 caractere → bloqueada', () {
      final i = DeliveryAddressQuality.issues(rua: 'R', bairro: 'Centro', cidade: 'Rio');
      expect(i, {'rua': 'Informe o nome completo da rua.'});
    });

    test('rua com 2 caracteres → bloqueada; pontuação/espaço não contam', () {
      expect(DeliveryAddressQuality.issues(rua: 'Ru', bairro: 'Centro', cidade: 'Rio').keys, ['rua']);
      expect(DeliveryAddressQuality.issues(rua: ' R. ', bairro: 'Centro', cidade: 'Rio').keys, ['rua']);
      expect(DeliveryAddressQuality.meaningfulLength('  R . - '), 1);
    });

    test('rua válida → permitida', () {
      expect(DeliveryAddressQuality.issues(rua: 'Rua', bairro: 'Vl', cidade: 'Rio'), isEmpty);
      expect(
        DeliveryAddressQuality.issues(rua: 'Av. São João', bairro: 'Centro', cidade: 'São Paulo'),
        isEmpty,
      );
    });

    test('bairro e cidade curtos → mensagem por campo; vazio fica com a regra de obrigatório', () {
      final i = DeliveryAddressQuality.issues(rua: 'Rua A', bairro: 'C', cidade: 'X');
      expect(i.keys.toSet(), {'bairro', 'cidade'});
      expect(DeliveryAddressQuality.issues(rua: '', bairro: '', cidade: ''), isEmpty);
    });

    test('checkout público usa a regra e mostra o erro no campo', () {
      final src =
          File('lib/screens/public_catalog/widgets/carrinho_sheet_web.dart').readAsStringSync();
      final start = src.indexOf('bool _validarCampos()');
      final validar = src.substring(start, src.indexOf('bool _validarItensComPreco()', start));
      expect(validar, contains('DeliveryAddressQuality.issues('));
      expect(validar, contains('_erroPorCampo[e.key] = e.value'));
      expect(validar.indexOf('DeliveryAddressQuality.issues('),
          greaterThan(validar.indexOf('if (!isRetirada) {')),
          reason: 'retirada não exige endereço');
      expect(src, contains('errorText: hasError ? _erroPorCampo[campoKey] : null'));
      for (final msg in [
        DeliveryAddressQuality.streetMessage,
        DeliveryAddressQuality.districtMessage,
        DeliveryAddressQuality.cityMessage,
      ]) {
        expect(msg.contains('Melhor Envio') || msg.contains('SuperFrete'), isFalse,
            reason: 'sem nome de provedor na validação do checkout');
      }
    });
  });

  group('painel: endereço pendente de correção', () {
    testWidgets('failed + correção pendente → sem "Tentar novamente"; mostra orientação e "Corrigir endereço"',
        (tester) async {
      await _pump(tester, _order(errorCode: 'RECIPIENT_ADDRESS_INVALID', addressCorrectionRequired: true));
      expect(_retryButton, findsNothing);
      expect(_prompt, findsOneWidget);
      expect(find.text('Corrija o endereço de entrega para tentar novamente.'), findsOneWidget);
      expect(_fixButton, findsOneWidget);
      expect(find.text('Corrigir endereço'), findsOneWidget);
      expect(
        find.text('Endereço de entrega incompleto. Corrija os dados do destinatário antes de tentar novamente.'),
        findsOneWidget,
      );
    });

    testWidgets('failed sem correção pendente → "Tentar novamente" e "Corrigir endereço"', (tester) async {
      await _pump(tester, _order());
      expect(_retryButton, findsOneWidget);
      expect(_fixButton, findsOneWidget);
      expect(_prompt, findsNothing);
    });

    testWidgets('nunca exportado → "Editar endereço de entrega", sem retry', (tester) async {
      await _pump(tester, _order(exportStatus: null, errorCode: null, status: 'pendente'));
      expect(_retryButton, findsNothing);
      expect(find.text('Editar endereço de entrega'), findsOneWidget);
    });

    testWidgets('exportado, incerto, sem permissão ou cancelado → sem edição', (tester) async {
      await _pump(tester, _order(exportStatus: 'exported', errorCode: null));
      expect(_fixButton, findsNothing);
      await _pump(tester, _order(exportStatus: 'unknown', errorCode: null));
      await tester.pumpAndSettle();
      expect(_fixButton, findsNothing);
      await _pump(tester, _order(), canManage: false);
      await tester.pumpAndSettle();
      expect(_fixButton, findsNothing);
      await _pump(tester, _order(status: 'cancelado'));
      await tester.pumpAndSettle();
      expect(_fixButton, findsNothing);
    });

    testWidgets('servidor recusa retry idêntico → botão some; toques seguintes impossíveis', (tester) async {
      var calls = 0;
      await _pump(tester, _order(), onRetry: ({resolution}) async {
        calls++;
        return {
          'ok': false,
          'message': ShippingExportService.retryDataUnchangedMessage,
          'errorCode': 'SHIPPING_RETRY_DATA_UNCHANGED',
          'addressCorrectionRequired': true,
        };
      });
      await tester.tap(_retryButton);
      await tester.pumpAndSettle();
      expect(calls, 1);
      expect(_retryButton, findsNothing);
      expect(_prompt, findsOneWidget);
      expect(find.text(ShippingExportService.retryDataUnchangedMessage), findsOneWidget);
      expect(_fixButton, findsOneWidget);
    });

    testWidgets('retry devolve RECIPIENT_ADDRESS_INVALID → passa a pedir correção', (tester) async {
      await _pump(tester, _order(), onRetry: ({resolution}) async => {
            'ok': false,
            'status': 'failed',
            'errorCode': 'RECIPIENT_ADDRESS_INVALID',
            'addressCorrectionRequired': true,
          });
      await tester.tap(_retryButton);
      await tester.pumpAndSettle();
      expect(_retryButton, findsNothing);
      expect(_prompt, findsOneWidget);
    });

    testWidgets('corrigir endereço válido + mesmo CEP → recarrega e libera "Tentar novamente"', (tester) async {
      final saved = <Map<String, String>>[];
      var reloads = 0;
      await _pump(
        tester,
        _order(errorCode: 'RECIPIENT_ADDRESS_INVALID', addressCorrectionRequired: true),
        onSaveAddress: (address) async {
          saved.add(address);
          return {'ok': true, 'changedFields': ['street'], 'quoteValid': true, 'quoteErrorCode': null};
        },
        onReload: () async {
          reloads++;
          return _order(
            errorCode: 'RECIPIENT_ADDRESS_INVALID',
            addressCorrectionRequired: false,
            rua: 'Avenida Rio Branco',
          );
        },
      );
      await tester.tap(_fixButton);
      await tester.pumpAndSettle();
      expect(find.text('Corrigir endereço de entrega'), findsOneWidget);
      await _fillStreet(tester, 'Avenida Rio Branco');
      await tester.tap(find.byKey(const Key('delivery-address-save')));
      await tester.pumpAndSettle();
      expect(saved, hasLength(1));
      expect(saved.single['street'], 'Avenida Rio Branco');
      expect(saved.single['postalCode'], '20040020');
      expect(saved.single['state'], 'RJ');
      expect(reloads, 1);
      expect(_prompt, findsNothing);
      expect(_retryButton, findsOneWidget);
      expect(find.text('Endereço atualizado.'), findsOneWidget);
    });

    testWidgets('CEP alterado → aviso de nova cotação e sem "Tentar novamente"', (tester) async {
      await _pump(
        tester,
        _order(errorCode: 'RECIPIENT_ADDRESS_INVALID', addressCorrectionRequired: true),
        onSaveAddress: (address) async => {
          'ok': true,
          'changedFields': ['street', 'postalCode'],
          'quoteValid': false,
          'quoteErrorCode': 'SHIPPING_QUOTE_DESTINATION_MISMATCH',
        },
        onReload: () async => _order(
          errorCode: 'RECIPIENT_ADDRESS_INVALID',
          addressCorrectionRequired: false,
          rua: 'Avenida Rio Branco',
        ),
      );
      await tester.tap(_fixButton);
      await tester.pumpAndSettle();
      await _fillStreet(tester, 'Avenida Rio Branco');
      await tester.enterText(find.byKey(const Key('delivery-address-postalCode')), '22041-001');
      await tester.pump();
      expect(find.byKey(const Key('delivery-address-cep-warning')), findsOneWidget);
      await tester.tap(find.byKey(const Key('delivery-address-save')));
      await tester.pumpAndSettle();
      expect(_retryButton, findsNothing);
      expect(find.textContaining('nova cotação'), findsOneWidget);
    });
  });

  group('ledger antigo (sem marca do servidor): endereço atual avaliado na hora', () {
    testWidgets('caso Nathy: falha 422 antiga + rua com 1 caractere → correção imediata, sem "Tentar novamente"',
        (tester) async {
      var retries = 0;
      await _pump(
        tester,
        _order(rua: 'R'),
        onRetry: ({resolution}) async {
          retries++;
          return {'ok': false};
        },
      );
      expect(_prompt, findsOneWidget);
      expect(find.text('Corrija o endereço de entrega para tentar novamente.'), findsOneWidget);
      expect(find.widgetWithText(FilledButton, 'Corrigir endereço'), findsOneWidget);
      expect(_retryButton, findsNothing);
      expect(retries, 0, reason: 'nenhum retry bloqueado só para atualizar a tela');
    });

    testWidgets('ledger antigo + bairro ou cidade curtos (ou vazios) → mesmo estado de correção', (tester) async {
      for (final endereco in [
        {'rua': 'Av Rio Branco', 'bairro': 'C', 'cidade': 'Rio de Janeiro'},
        {'rua': 'Av Rio Branco', 'bairro': 'Centro', 'cidade': ''},
      ]) {
        final o = _order();
        final cliente = Map<String, dynamic>.from(o['cliente'] as Map);
        cliente['endereco'] = <String, dynamic>{...cliente['endereco'] as Map, ...endereco};
        await _pump(tester, {...o, 'cliente': cliente});
        await tester.pumpAndSettle();
        expect(_prompt, findsOneWidget, reason: '$endereco');
        expect(_retryButton, findsNothing, reason: '$endereco');
      }
    });

    testWidgets('ledger antigo + endereço atual válido → "Tentar novamente" disponível (servidor decide)',
        (tester) async {
      await _pump(tester, _order());
      expect(_prompt, findsNothing);
      expect(_retryButton, findsOneWidget);
      expect(find.widgetWithText(OutlinedButton, 'Corrigir endereço'), findsOneWidget);
    });

    testWidgets('caso Nathy: corrige a rua (mesmo CEP) sem releitura → libera um "Tentar novamente"',
        (tester) async {
      await _pump(
        tester,
        _order(rua: 'R'),
        onSaveAddress: (address) async =>
            {'ok': true, 'changedFields': ['street'], 'quoteValid': true, 'quoteErrorCode': null},
      );
      expect(_retryButton, findsNothing);
      await tester.tap(_fixButton);
      await tester.pumpAndSettle();
      await _fillStreet(tester, 'Avenida Rio Branco');
      await tester.tap(find.byKey(const Key('delivery-address-save')));
      await tester.pumpAndSettle();
      expect(_prompt, findsNothing);
      expect(_retryButton, findsOneWidget);
    });

    testWidgets('dado inalterado fora do endereço → sem "Tentar novamente" e sem pedir correção de endereço',
        (tester) async {
      const msg = 'Os dados recusados pelo provedor de frete ainda não foram alterados. '
          'Corrija o pedido ou o remetente antes de tentar novamente.';
      await _pump(tester, _order(), onRetry: ({resolution}) async => {
            'ok': false,
            'message': msg,
            'errorCode': 'SHIPPING_RETRY_DATA_UNCHANGED',
          });
      await tester.tap(_retryButton);
      await tester.pumpAndSettle();
      expect(_retryButton, findsNothing);
      expect(_prompt, findsNothing);
      expect(find.text(msg), findsOneWidget);
    });

    test('regra do endereço salvo: mesma leitura do servidor (rua, logradouro de reserva)', () {
      expect(DeliveryAddressQuality.orderAddressNeedsCorrection(
          {'rua': 'R', 'bairro': 'Centro', 'cidade': 'Rio'}), isTrue);
      expect(DeliveryAddressQuality.orderAddressNeedsCorrection(
          {'rua': 'Rua', 'bairro': 'Vl', 'cidade': 'Rio'}), isFalse);
      expect(DeliveryAddressQuality.orderAddressNeedsCorrection(
          {'logradouro': 'Rua das Flores', 'bairro': 'Centro', 'cidade': 'Rio'}), isFalse);
      expect(DeliveryAddressQuality.orderAddressNeedsCorrection(
          {'rua': 'Rua A', 'bairro': '', 'cidade': 'Rio'}), isTrue);
      expect(DeliveryAddressQuality.orderAddressNeedsCorrection(null), isFalse,
          reason: 'sem bloco de endereço o servidor decide');
    });
  });

  group('diálogo de correção', () {
    testWidgets('rua com 1 ou 2 caracteres → erro no campo e nada é enviado', (tester) async {
      var calls = 0;
      await _pump(
        tester,
        _order(errorCode: 'RECIPIENT_ADDRESS_INVALID', addressCorrectionRequired: true),
        onSaveAddress: (address) async {
          calls++;
          return {'ok': true, 'changedFields': ['street']};
        },
      );
      await tester.tap(_fixButton);
      await tester.pumpAndSettle();
      for (final street in ['R', 'Ru', ' R. ']) {
        await _fillStreet(tester, street);
        await tester.tap(find.byKey(const Key('delivery-address-save')));
        await tester.pumpAndSettle();
        expect(find.text('Informe o nome completo da rua.'), findsOneWidget, reason: street);
      }
      expect(calls, 0);
    });

    testWidgets('recusa do servidor mostra mensagem segura e mantém o diálogo', (tester) async {
      await _pump(
        tester,
        _order(errorCode: 'RECIPIENT_ADDRESS_INVALID', addressCorrectionRequired: true),
        onSaveAddress: (address) async => {
          'ok': false,
          'message': 'O endereço deste pedido não pode mais ser alterado.',
        },
      );
      await tester.tap(_fixButton);
      await tester.pumpAndSettle();
      await _fillStreet(tester, 'Avenida Rio Branco');
      await tester.tap(find.byKey(const Key('delivery-address-save')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('delivery-address-server-message')), findsOneWidget);
      expect(find.text('Corrigir endereço de entrega'), findsOneWidget);
    });

    testWidgets('salvar duas vezes seguidas → uma chamada', (tester) async {
      var calls = 0;
      final done = Completer<Map<String, dynamic>>();
      await _pump(
        tester,
        _order(errorCode: 'RECIPIENT_ADDRESS_INVALID', addressCorrectionRequired: true),
        onSaveAddress: (address) {
          calls++;
          return done.future;
        },
      );
      await tester.tap(_fixButton);
      await tester.pumpAndSettle();
      await _fillStreet(tester, 'Avenida Rio Branco');
      await tester.tap(find.byKey(const Key('delivery-address-save')));
      await tester.pump();
      await tester.tap(find.byKey(const Key('delivery-address-save')), warnIfMissed: false);
      await tester.pump();
      expect(calls, 1);
      done.complete({'ok': true, 'changedFields': <String>[]});
      await tester.pumpAndSettle();
    });
  });

  group('regras puras e ligações', () {
    test('showRetry some com correção pendente', () {
      bool show({bool pending = false}) => ShippingExportService.showRetry(
            canManage: true,
            orderStatus: 'confirmado',
            provider: 'melhor_envio',
            exportStatus: 'failed',
            shipmentId: null,
            addressCorrectionRequired: pending,
          );
      expect(show(), isTrue);
      expect(show(pending: true), isFalse);
    });

    test('canEditAddress: failed ou nunca exportado, sem ID do provedor, com permissão', () {
      bool edit({
        bool canManage = true,
        String orderStatus = 'confirmado',
        String provider = 'melhor_envio',
        String? exportStatus = 'failed',
        String? shipmentId,
      }) =>
          ShippingExportService.canEditAddress(
            canManage: canManage,
            orderStatus: orderStatus,
            provider: provider,
            exportStatus: exportStatus,
            shipmentId: shipmentId,
          );
      expect(edit(), isTrue);
      expect(edit(exportStatus: null), isTrue);
      expect(edit(provider: 'superfrete'), isTrue);
      expect(edit(canManage: false), isFalse);
      expect(edit(exportStatus: 'exported'), isFalse);
      expect(edit(exportStatus: 'unknown'), isFalse);
      expect(edit(exportStatus: 'exporting'), isFalse);
      expect(edit(shipmentId: 'x'), isFalse);
      expect(edit(provider: 'manual'), isFalse);
      expect(edit(orderStatus: 'cancelado'), isFalse);
    });

    test('aviso do card e mensagens dos códigos novos', () {
      expect(
        ShippingExportService.cardAttentionText('failed',
            provider: 'melhor_envio', addressCorrectionRequired: true),
        'Endereço de entrega incompleto. Toque em Ver para corrigir.',
      );
      expect(ShippingExportService.messageForErrorCode('RECIPIENT_ADDRESS_INVALID'),
          ShippingExportService.recipientAddressInvalidMessage);
      expect(ShippingExportService.messageForErrorCode('SHIPPING_RETRY_DATA_UNCHANGED'),
          ShippingExportService.retryDataUnchangedMessage);
    });

    test('serviço chama só o callable; tela liga a correção ao painel', () {
      final src = File('lib/services/shipping_export_service.dart').readAsStringSync();
      expect(src, contains("httpsCallable('updatePrePedidoDeliveryAddress')"));
      expect(src.contains('providerShipmentId'), isFalse);
      final dialog = File('lib/widgets/delivery_address_edit_dialog.dart').readAsStringSync();
      expect(dialog.contains('httpsCallable'), isFalse);
      expect(dialog.contains('FirebaseFirestore'), isFalse);
      final screen = File('lib/screens/pre_pedidos_screen.dart').readAsStringSync();
      expect(screen, contains('onSaveAddress: (address) => ShippingExportService.updateDeliveryAddress('));
      expect(screen, contains("export['addressCorrectionRequired'] == true"));
      expect(screen, contains('DeliveryAddressQuality.orderAddressNeedsCorrection('),
          reason: 'card da lista avalia o endereço atual (ledger antigo)');
    });
  });
}
