import 'dart:typed_data';

import 'json.dart';

class BankAccount {
  const BankAccount({
    required this.id,
    required this.bankName,
    required this.accountHolder,
    required this.accountNumber,
    required this.ifsc,
    required this.upiId,
    this.upiQr,
    required this.limit,
    required this.amountLimit,
    required this.txnLimit,
    this.isActive = false,
  });

  final String id;
  final String bankName;
  final String accountHolder;
  final String accountNumber;
  final String ifsc;
  final String upiId;

  /// The uploaded UPI QR code as an image data URL
  /// (`data:image/png;base64,…`), or null when none was uploaded.
  final String? upiQr;

  /// Daily limit. The API sends it as both `limit` and `dailyLimit`.
  final int limit;
  final double amountLimit;
  final int txnLimit;
  final bool isActive;

  /// The QR image bytes, or null when there is no QR or it is not a valid
  /// data URL.
  Uint8List? get upiQrBytes => decodeImageDataUrl(upiQr);

  factory BankAccount.fromJson(Map<String, dynamic> json) {
    final qr = json['upiQr'];
    return BankAccount(
      id: asString(json['id']),
      bankName: asString(json['bankName']),
      accountHolder: asString(json['accountHolder']),
      accountNumber: asString(json['accountNumber']),
      ifsc: asString(json['ifsc']),
      upiId: asString(json['upiId']),
      upiQr: qr is String && qr.isNotEmpty ? qr : null,
      limit: asInt(json['limit'] ?? json['dailyLimit']),
      amountLimit: asDouble(json['amountLimit']),
      txnLimit: asInt(json['txnLimit']),
      isActive: asBool(json['isActive']),
    );
  }

  /// The body the API accepts on create and update. `id` is in the path, not
  /// the body. `upiQr` is always sent, so a null removes a stored QR.
  Map<String, dynamic> toJson() => {
        'bankName': bankName,
        'accountHolder': accountHolder,
        'accountNumber': accountNumber,
        'ifsc': ifsc,
        'upiId': upiId,
        'upiQr': upiQr,
        'limit': limit,
        'amountLimit': amountLimit,
        'txnLimit': txnLimit,
        'isActive': isActive,
      };

  /// Pass [clearUpiQr] to drop the QR, since a null [upiQr] keeps it.
  BankAccount copyWith({
    String? id,
    String? bankName,
    String? accountHolder,
    String? accountNumber,
    String? ifsc,
    String? upiId,
    String? upiQr,
    bool clearUpiQr = false,
    int? limit,
    double? amountLimit,
    int? txnLimit,
    bool? isActive,
  }) {
    return BankAccount(
      id: id ?? this.id,
      bankName: bankName ?? this.bankName,
      accountHolder: accountHolder ?? this.accountHolder,
      accountNumber: accountNumber ?? this.accountNumber,
      ifsc: ifsc ?? this.ifsc,
      upiId: upiId ?? this.upiId,
      upiQr: clearUpiQr ? null : (upiQr ?? this.upiQr),
      limit: limit ?? this.limit,
      amountLimit: amountLimit ?? this.amountLimit,
      txnLimit: txnLimit ?? this.txnLimit,
      isActive: isActive ?? this.isActive,
    );
  }
}

/// The bytes of a `data:image/...;base64,` URL, or null if [url] is not one.
Uint8List? decodeImageDataUrl(String? url) {
  if (url == null || !url.startsWith('data:image/')) return null;
  try {
    return UriData.parse(url).contentAsBytes();
  } on FormatException {
    return null;
  }
}

/// Wraps image [bytes] in a data URL, naming the type from the file header.
/// Falls back to JPEG, which is what the picker produces when it re-encodes.
String encodeImageDataUrl(Uint8List bytes) {
  return UriData.fromBytes(bytes, mimeType: _imageMimeType(bytes)).toString();
}

String _imageMimeType(Uint8List b) {
  bool starts(List<int> sig, [int offset = 0]) {
    if (b.length < offset + sig.length) return false;
    for (var i = 0; i < sig.length; i++) {
      if (b[offset + i] != sig[i]) return false;
    }
    return true;
  }

  if (starts([0x89, 0x50, 0x4E, 0x47])) return 'image/png';
  if (starts([0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp';
  }
  return 'image/jpeg';
}
