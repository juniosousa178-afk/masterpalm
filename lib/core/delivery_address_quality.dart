// lib/core/delivery_address_quality.dart
// Regra interna de qualidade do MasterPalm para endereço de entrega (não é
// exigência documentada de transportadora). Espelha MASTERPALM_ADDRESS_MIN_LENGTH
// em functions/src/shippingExport.js; o servidor valida de novo e é a autoridade.

class DeliveryAddressQuality {
  DeliveryAddressQuality._();

  static const int minStreet = 3;
  static const int minDistrict = 2;
  static const int minCity = 2;

  static const String streetMessage = 'Informe o nome completo da rua.';
  static const String districtMessage = 'Informe o nome completo do bairro.';
  static const String cityMessage = 'Informe o nome completo da cidade.';

  static final RegExp _meaningful = RegExp(r'[\p{L}\p{N}]', unicode: true);

  /// Letras e dígitos; espaços e pontuação de formatação não contam.
  static int meaningfulLength(String? value) =>
      _meaningful.allMatches(value ?? '').length;

  /// Campos preenchidos mas curtos demais → mensagem por campo
  /// (chaves `rua`, `bairro`, `cidade`). Campo vazio fica com a regra de
  /// obrigatório de quem chama.
  static Map<String, String> issues({
    required String rua,
    required String bairro,
    required String cidade,
  }) {
    final out = <String, String>{};
    if (rua.trim().isNotEmpty && meaningfulLength(rua) < minStreet) {
      out['rua'] = streetMessage;
    }
    if (bairro.trim().isNotEmpty && meaningfulLength(bairro) < minDistrict) {
      out['bairro'] = districtMessage;
    }
    if (cidade.trim().isNotEmpty && meaningfulLength(cidade) < minCity) {
      out['cidade'] = cityMessage;
    }
    return out;
  }

  /// Endereço salvo no pedido (`cliente.endereco`) que o servidor recusaria
  /// antes de chamar o provedor: rua, bairro ou cidade vazios ou curtos demais.
  /// Mesma leitura de `buildRecipient` (`rua`, com `logradouro` de reserva).
  /// Sem bloco de endereço no pedido não há o que avaliar: o servidor decide.
  static bool orderAddressNeedsCorrection(Object? endereco) {
    if (endereco is! Map) return false;
    String text(Object? v) => (v ?? '').toString();
    return meaningfulLength(text(endereco['rua'] ?? endereco['logradouro'])) < minStreet ||
        meaningfulLength(text(endereco['bairro'])) < minDistrict ||
        meaningfulLength(text(endereco['cidade'])) < minCity;
  }
}
