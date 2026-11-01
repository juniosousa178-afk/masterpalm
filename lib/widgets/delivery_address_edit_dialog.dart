// lib/widgets/delivery_address_edit_dialog.dart
// "Corrigir endereço" do pré-pedido: só os campos de entrega usados no frete.
// A gravação é do servidor (callable); aqui só checagem local e envio.

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/delivery_address_quality.dart';

typedef DeliveryAddressSave = Future<Map<String, dynamic>> Function(
  Map<String, String> address,
);

class DeliveryAddressEditDialog extends StatefulWidget {
  const DeliveryAddressEditDialog({
    super.key,
    required this.endereco,
    required this.onSave,
  });

  /// `cliente.endereco` atual do pedido.
  final Map<String, dynamic> endereco;
  final DeliveryAddressSave onSave;

  /// Resultado do servidor quando salvo; `null` se cancelado.
  static Future<Map<String, dynamic>?> show(
    BuildContext context, {
    required Map<String, dynamic> endereco,
    required DeliveryAddressSave onSave,
  }) {
    return showDialog<Map<String, dynamic>>(
      context: context,
      barrierDismissible: false,
      builder: (_) => DeliveryAddressEditDialog(endereco: endereco, onSave: onSave),
    );
  }

  @override
  State<DeliveryAddressEditDialog> createState() =>
      _DeliveryAddressEditDialogState();
}

class _DeliveryAddressEditDialogState extends State<DeliveryAddressEditDialog> {
  static const _ufs = {
    'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
    'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
  };

  late final Map<String, TextEditingController> _c;
  late final String _cepOriginal;
  final Map<String, String> _errors = {};
  String? _serverMessage;
  bool _saving = false;

  String _field(List<String> keys) {
    for (final k in keys) {
      final v = widget.endereco[k];
      if (v != null && v.toString().trim().isNotEmpty) return v.toString().trim();
    }
    return '';
  }

  static String _digits(String v) => v.replaceAll(RegExp(r'[^0-9]'), '');

  @override
  void initState() {
    super.initState();
    _c = {
      'street': TextEditingController(text: _field(['rua', 'logradouro'])),
      'number': TextEditingController(text: _field(['numero'])),
      'complement': TextEditingController(text: _field(['complemento'])),
      'district': TextEditingController(text: _field(['bairro'])),
      'city': TextEditingController(text: _field(['cidade'])),
      'state': TextEditingController(text: _field(['estado', 'uf']).toUpperCase()),
      'postalCode': TextEditingController(text: _field(['cep'])),
    };
    _cepOriginal = _digits(_c['postalCode']!.text);
    _c['postalCode']!.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    for (final c in _c.values) {
      c.dispose();
    }
    super.dispose();
  }

  String _t(String k) => _c[k]!.text.trim();

  bool get _cepChanged {
    final d = _digits(_t('postalCode'));
    return d.length == 8 && _cepOriginal.isNotEmpty && d != _cepOriginal;
  }

  Map<String, String> _validate() {
    final e = <String, String>{};
    if (DeliveryAddressQuality.meaningfulLength(_t('street')) <
        DeliveryAddressQuality.minStreet) {
      e['street'] = DeliveryAddressQuality.streetMessage;
    }
    if (_t('number').isEmpty) e['number'] = 'Informe o número.';
    if (DeliveryAddressQuality.meaningfulLength(_t('district')) <
        DeliveryAddressQuality.minDistrict) {
      e['district'] = DeliveryAddressQuality.districtMessage;
    }
    if (DeliveryAddressQuality.meaningfulLength(_t('city')) <
        DeliveryAddressQuality.minCity) {
      e['city'] = DeliveryAddressQuality.cityMessage;
    }
    if (!_ufs.contains(_t('state').toUpperCase())) e['state'] = 'Informe a UF.';
    if (_digits(_t('postalCode')).length != 8) {
      e['postalCode'] = 'Informe um CEP válido com 8 dígitos.';
    }
    return e;
  }

  Future<void> _save() async {
    if (_saving) return;
    final errors = _validate();
    setState(() {
      _errors
        ..clear()
        ..addAll(errors);
      _serverMessage = null;
    });
    if (errors.isNotEmpty) return;
    setState(() => _saving = true);
    final res = await widget.onSave({
      'street': _t('street'),
      'number': _t('number'),
      'complement': _t('complement'),
      'district': _t('district'),
      'city': _t('city'),
      'state': _t('state').toUpperCase(),
      'postalCode': _digits(_t('postalCode')),
    });
    if (!mounted) return;
    if (res['ok'] == true) {
      Navigator.of(context).pop(res);
      return;
    }
    final fields = res['fields'];
    final message = (res['message'] ?? 'Não foi possível salvar o endereço.').toString();
    setState(() {
      _saving = false;
      _serverMessage = message;
      if (fields is List) {
        for (final f in fields) {
          _errors[f.toString()] = message;
        }
      }
    });
  }

  Widget _input(
    String key,
    String label, {
    TextInputType? keyboard,
    List<TextInputFormatter>? formatters,
    TextCapitalization caps = TextCapitalization.words,
  }) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: TextField(
        key: Key('delivery-address-$key'),
        controller: _c[key],
        enabled: !_saving,
        keyboardType: keyboard,
        inputFormatters: formatters,
        textCapitalization: caps,
        decoration: InputDecoration(
          labelText: label,
          errorText: _errors[key],
          errorMaxLines: 2,
          border: const OutlineInputBorder(),
          isDense: true,
        ),
        onChanged: (_) {
          if (_errors.containsKey(key)) setState(() => _errors.remove(key));
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Corrigir endereço de entrega'),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _input('street', 'Rua *'),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(child: _input('number', 'Número *', keyboard: TextInputType.text)),
                  const SizedBox(width: 8),
                  Expanded(flex: 2, child: _input('complement', 'Complemento')),
                ],
              ),
              _input('district', 'Bairro *'),
              _input('city', 'Cidade *'),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: _input(
                      'state',
                      'UF *',
                      caps: TextCapitalization.characters,
                      formatters: [
                        FilteringTextInputFormatter.allow(RegExp(r'[A-Za-z]')),
                        LengthLimitingTextInputFormatter(2),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    flex: 2,
                    child: _input(
                      'postalCode',
                      'CEP *',
                      keyboard: TextInputType.number,
                      caps: TextCapitalization.none,
                      formatters: [
                        FilteringTextInputFormatter.allow(RegExp(r'[0-9\-]')),
                        LengthLimitingTextInputFormatter(9),
                      ],
                    ),
                  ),
                ],
              ),
              if (_cepChanged)
                Text(
                  'Ao mudar o CEP, a cotação de frete deste pedido deixa de valer: '
                  'o envio automático só será possível com uma nova cotação.',
                  key: const Key('delivery-address-cep-warning'),
                  style: TextStyle(fontSize: 12, color: Colors.orange.shade800),
                ),
              if (_serverMessage != null)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text(
                    _serverMessage!,
                    key: const Key('delivery-address-server-message'),
                    style: TextStyle(fontSize: 12, color: Colors.red.shade700),
                  ),
                ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: _saving ? null : () => Navigator.of(context).pop(),
          child: const Text('Cancelar'),
        ),
        FilledButton(
          key: const Key('delivery-address-save'),
          onPressed: _saving ? null : _save,
          child: Text(_saving ? 'Salvando...' : 'Salvar endereço'),
        ),
      ],
    );
  }
}
