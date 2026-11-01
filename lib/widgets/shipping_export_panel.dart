// lib/widgets/shipping_export_panel.dart
// Seção ENVIO do pedido: estado da exportação (Melhor Envio/SuperFrete) e ações do lojista.
// O retry só acontece por toque explícito; nunca automático, nunca repetido sozinho.

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/delivery_address_quality.dart';
import '../core/logger.dart';
import '../services/shipping_export_service.dart';
import 'delivery_address_edit_dialog.dart';

typedef ShippingExportRetry = Future<Map<String, dynamic>> Function({
  ShippingExportResolution? resolution,
});
typedef ShippingOrderReload = Future<Map<String, dynamic>?> Function();

class ShippingExportPanel extends StatefulWidget {
  const ShippingExportPanel({
    super.key,
    required this.orderData,
    required this.canManage,
    required this.onRetry,
    this.onReload,
    this.onSaveAddress,
  });

  final Map<String, dynamic> orderData;
  final bool canManage;

  /// Deve chamar exclusivamente o callable `retryShippingExport`.
  final ShippingExportRetry onRetry;

  /// Relê o pedido do servidor quando o resultado do retry não veio na resposta.
  final ShippingOrderReload? onReload;

  /// Deve chamar exclusivamente o callable `updatePrePedidoDeliveryAddress`.
  final DeliveryAddressSave? onSaveAddress;

  @override
  State<ShippingExportPanel> createState() => _ShippingExportPanelState();
}

class _ShippingExportPanelState extends State<ShippingExportPanel> {
  static const Map<String, String> _siteUrls = {
    'melhor_envio': 'https://melhorenvio.com.br/',
    'superfrete': 'https://superfrete.com/',
  };

  late Map<String, dynamic> _order = widget.orderData;
  bool _busy = false;
  bool _unconfirmed = false;
  String? _notice;

  /// O servidor recusou o retry porque o dado rejeitado não mudou.
  bool _retryDataUnchanged = false;

  /// O dado rejeitado e inalterado é o endereço de entrega.
  bool _retryDataUnchangedAddress = false;

  /// CEP corrigido não confere com a cotação: reenviar falharia sem nova cotação.
  bool _quoteInvalidAfterEdit = false;

  @override
  void didUpdateWidget(ShippingExportPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!_busy && !identical(oldWidget.orderData, widget.orderData)) {
      _order = widget.orderData;
      _unconfirmed = false;
      _notice = null;
      _retryDataUnchanged = false;
      _retryDataUnchangedAddress = false;
      _quoteInvalidAfterEdit = false;
    }
  }

  static Map<String, dynamic> _map(Object? v) =>
      v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{};

  void _applyExport(String status, Object? errorCode, bool addressCorrectionRequired) {
    final shipping = _map(_order['shipping']);
    shipping['export'] = {
      ..._map(shipping['export']),
      'status': status,
      'lastErrorCode': errorCode,
      'addressCorrectionRequired': addressCorrectionRequired,
    };
    _order = {..._order, 'shipping': shipping};
  }

  Future<bool> _reload() async {
    final reload = widget.onReload;
    if (reload == null) return false;
    try {
      final fresh = await reload();
      if (fresh == null) return false;
      _order = fresh;
      return true;
    } catch (e) {
      logW('[ShippingExport] releitura do pedido falhou (type=${e.runtimeType})');
      return false;
    }
  }

  Future<void> _retry({ShippingExportResolution? resolution}) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _notice = null;
    });
    Map<String, dynamic> res;
    try {
      res = await widget.onRetry(resolution: resolution);
    } catch (e) {
      logW('[ShippingExport] retry falhou (type=${e.runtimeType})');
      res = {'ok': false, 'uncertain': true};
    }
    if (!mounted) return;

    final status = res['status']?.toString() ?? '';
    String? notice;
    var unconfirmed = false;
    var dataUnchanged = false;
    var dataUnchangedAddress = false;
    if (status.isNotEmpty) {
      _applyExport(status, res['errorCode'], res['addressCorrectionRequired'] == true);
    } else if (res['errorCode'] == 'SHIPPING_RETRY_DATA_UNCHANGED') {
      dataUnchanged = true;
      dataUnchangedAddress = res['addressCorrectionRequired'] == true;
      notice = dataUnchangedAddress
          ? ShippingExportService.retryDataUnchangedMessage
          : (res['message'] ?? ShippingExportService.retryDataUnchangedMessage).toString();
    } else {
      final reloaded = await _reload();
      if (!mounted) return;
      if (res['uncertain'] == true) {
        unconfirmed = !reloaded;
        notice = reloaded ? null : ShippingExportService.unconfirmedResultMessage;
      } else {
        notice = (res['message'] ?? ShippingExportService.exportFailedMessage)
            .toString();
      }
    }
    setState(() {
      _busy = false;
      _unconfirmed = unconfirmed;
      _retryDataUnchanged = dataUnchanged;
      _retryDataUnchangedAddress = dataUnchangedAddress;
      _notice = notice;
    });
  }

  /// Sem releitura do pedido: aplica localmente o endereço salvo pelo servidor.
  void _applySavedAddressLocally(Map<String, String> address) {
    final cliente = _map(_order['cliente']);
    final endereco = _map(cliente['endereco']);
    const keys = {
      'street': 'rua',
      'number': 'numero',
      'complement': 'complemento',
      'district': 'bairro',
      'city': 'cidade',
      'state': 'estado',
      'postalCode': 'cep',
    };
    keys.forEach((from, to) {
      final v = address[from];
      if (v != null) endereco[to] = v;
    });
    cliente['endereco'] = endereco;
    _order = {..._order, 'cliente': cliente};

    final shipping = _map(_order['shipping']);
    final export = _map(shipping['export']);
    if (export.isEmpty) return;
    shipping['export'] = {...export, 'addressCorrectionRequired': false};
    _order = {..._order, 'shipping': shipping};
  }

  Future<void> _editAddress(String provider) async {
    final save = widget.onSaveAddress;
    if (_busy || save == null) return;
    final cliente = _map(_order['cliente']);
    Map<String, String>? sent;
    final res = await DeliveryAddressEditDialog.show(
      context,
      endereco: _map(cliente['endereco']),
      onSave: (address) {
        sent = address;
        return save(address);
      },
    );
    if (res == null || !mounted) return;
    final changed = res['changedFields'] is List && (res['changedFields'] as List).isNotEmpty;
    if (!changed) {
      setState(() => _notice = 'Nenhuma alteração no endereço.');
      return;
    }
    setState(() => _busy = true);
    final reloaded = await _reload();
    if (!mounted) return;
    final saved = sent;
    if (!reloaded && saved != null) _applySavedAddressLocally(saved);
    final quoteMismatch = res['quoteValid'] == false &&
        res['quoteErrorCode'] == 'SHIPPING_QUOTE_DESTINATION_MISMATCH';
    final painel = provider == 'superfrete' ? 'da SuperFrete' : 'do Melhor Envio';
    setState(() {
      _busy = false;
      _retryDataUnchanged = false;
      _retryDataUnchangedAddress = false;
      _quoteInvalidAfterEdit = res['quoteValid'] == false;
      _notice = quoteMismatch
          ? 'Endereço salvo. O CEP mudou e não confere mais com a cotação do frete: '
              'é preciso uma nova cotação antes de enviar. Crie o envio manualmente no painel $painel.'
          : 'Endereço atualizado.';
    });
  }

  Future<void> _resolve(String providerLabel, ShippingExportResolution r) async {
    if (_busy) return;
    final enviar = r == ShippingExportResolution.notInCart;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(enviar ? 'Enviar novamente?' : 'Marcar como enviado?'),
        content: Text(
          enviar
              ? 'Confirme que você verificou o carrinho do $providerLabel e este envio não está lá. '
                  'Se estiver, ele ficará duplicado.'
              : 'Confirme que este envio já está no carrinho do $providerLabel. '
                  'Nenhum novo envio será criado.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(enviar ? 'Enviar' : 'Confirmar'),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    await _retry(resolution: r);
  }

  Future<void> _openSite(String url) async {
    try {
      await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
    } catch (e) {
      logW('Abrir site do provedor de frete falhou (type=${e.runtimeType})');
    }
  }

  @override
  Widget build(BuildContext context) {
    final shipping = _map(_order['shipping']);
    final exportState = _map(shipping['export']);
    final frete = _map(_order['frete']);

    final provider = (shipping['provider'] ?? frete['plataforma'] ?? '')
        .toString()
        .trim()
        .toLowerCase();
    final status = exportState['status']?.toString();
    final errorCode = exportState['lastErrorCode']?.toString();
    final serviceName =
        (shipping['serviceName'] ?? frete['nome'] ?? '').toString();
    final carrierName = (shipping['carrierName'] ?? '').toString();
    final servico = [carrierName, serviceName]
        .where((s) => s.trim().isNotEmpty)
        .toSet()
        .join(' ');
    final price = shipping['price'] ?? frete['valor'];
    final deadline = shipping['deadline'];
    final providerLabel = ShippingExportService.providerLabel(provider);
    final statusLines = ShippingExportService.statusLines(
      status,
      provider: provider,
      reconciledManually: exportState['reconciledManually'] == true,
    );
    // Ledger antigo não tem a marca do servidor: o endereço atual do pedido é
    // avaliado com a mesma regra interna (o servidor valida de novo no retry).
    final addressNeedsCorrection = DeliveryAddressQuality.orderAddressNeedsCorrection(
        _map(_order['cliente'])['endereco']);
    final correctionRequired = status == 'failed' &&
        (exportState['addressCorrectionRequired'] == true ||
            addressNeedsCorrection ||
            _retryDataUnchangedAddress);
    final showRetry = !_unconfirmed &&
        !_quoteInvalidAfterEdit &&
        !_retryDataUnchanged &&
        ShippingExportService.showRetry(
          canManage: widget.canManage,
          orderStatus: _order['status'],
          provider: provider,
          exportStatus: status,
          shipmentId: exportState['providerShipmentId'],
          addressCorrectionRequired: correctionRequired,
        );
    final canEditAddress = widget.onSaveAddress != null &&
        !_unconfirmed &&
        ShippingExportService.canEditAddress(
          canManage: widget.canManage,
          orderStatus: _order['status'],
          provider: provider,
          exportStatus: status,
          shipmentId: exportState['providerShipmentId'],
        );
    final showResolution = !_unconfirmed &&
        widget.canManage &&
        ShippingExportService.needsResolution(status);
    final errorMsg =
        ShippingExportService.messageForErrorCode(errorCode, provider: provider);
    final isError = ShippingExportService.needsAttention(status);
    final siteUrl = _siteUrls[provider];
    final muted = TextStyle(fontSize: 12, color: Colors.grey.shade700);
    final warn = TextStyle(fontSize: 12, color: Colors.orange.shade800);

    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: const Color(0xFFF8FAFC),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(
          color: isError ? Colors.orange.shade300 : Colors.grey.shade300,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'ENVIO',
            style: TextStyle(
              fontWeight: FontWeight.w700,
              letterSpacing: 0.5,
              color: Colors.grey.shade800,
            ),
          ),
          const SizedBox(height: 8),
          Text(providerLabel, style: const TextStyle(fontWeight: FontWeight.w600)),
          if (servico.isNotEmpty) Text(servico),
          if (price is num) ...[
            const SizedBox(height: 6),
            Text('Frete pago pelo cliente:', style: muted),
            Text('R\$ ${price.toStringAsFixed(2).replaceAll('.', ',')}'),
          ],
          if (deadline is num && deadline > 0) ...[
            const SizedBox(height: 6),
            Text('Prazo informado:', style: muted),
            Text('${deadline.toInt()} dias úteis'),
          ],
          const SizedBox(height: 6),
          Text('Status:', style: muted),
          for (final line in statusLines)
            Text(line, style: isError ? TextStyle(color: Colors.orange.shade800) : null),
          if (isError && errorMsg.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(errorMsg, style: warn),
            ),
          if (correctionRequired && widget.canManage)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(
                ShippingExportService.addressCorrectionPrompt,
                key: const Key('shipping-address-correction-prompt'),
                style: warn.copyWith(fontWeight: FontWeight.w600),
              ),
            ),
          if (_notice != null)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(_notice!, key: const Key('shipping-export-notice'), style: warn),
            ),
          if (showRetry ||
              showResolution ||
              canEditAddress ||
              (status == 'exported' && siteUrl != null)) ...[
            const SizedBox(height: 10),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                if (canEditAddress && correctionRequired)
                  FilledButton.icon(
                    key: const Key('shipping-fix-address-button'),
                    onPressed: _busy ? null : () => _editAddress(provider),
                    icon: const Icon(Icons.edit_location_alt, size: 18),
                    label: const Text('Corrigir endereço'),
                  )
                else if (canEditAddress)
                  OutlinedButton.icon(
                    key: const Key('shipping-fix-address-button'),
                    onPressed: _busy ? null : () => _editAddress(provider),
                    icon: const Icon(Icons.edit_location_alt, size: 18),
                    label: Text(status == 'failed'
                        ? 'Corrigir endereço'
                        : 'Editar endereço de entrega'),
                  ),
                if (showRetry)
                  OutlinedButton.icon(
                    key: const Key('shipping-retry-button'),
                    onPressed: _busy ? null : () => _retry(),
                    icon: _busy
                        ? const SizedBox(
                            width: 16,
                            height: 16,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.refresh, size: 18),
                    label: Text(_busy ? 'Enviando...' : 'Tentar novamente'),
                  ),
                if (showResolution && siteUrl != null)
                  OutlinedButton.icon(
                    onPressed: () => _openSite(siteUrl),
                    icon: const Icon(Icons.open_in_new, size: 18),
                    label: const Text('Verificar carrinho'),
                  ),
                if (showResolution)
                  OutlinedButton.icon(
                    onPressed: _busy
                        ? null
                        : () => _resolve(
                              providerLabel,
                              ShippingExportResolution.alreadyInCart,
                            ),
                    icon: const Icon(Icons.check, size: 18),
                    label: const Text('Já está no carrinho'),
                  ),
                if (showResolution && ShippingExportService.canResendTo(provider))
                  OutlinedButton.icon(
                    onPressed: _busy
                        ? null
                        : () => _resolve(
                              providerLabel,
                              ShippingExportResolution.notInCart,
                            ),
                    icon: const Icon(Icons.send, size: 18),
                    label: const Text('Não está no carrinho — enviar'),
                  ),
                if (status == 'exported' && siteUrl != null)
                  OutlinedButton.icon(
                    onPressed: () => _openSite(siteUrl),
                    icon: const Icon(Icons.open_in_new, size: 18),
                    label: Text(provider == 'superfrete'
                        ? 'Abrir na SuperFrete'
                        : 'Abrir no Melhor Envio'),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
