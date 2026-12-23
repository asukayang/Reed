import Foundation
import Security

/// WebDAV passwords live only in the iOS Keychain. The reader core keeps a `credential_ref`
/// in SQLite; this store maps that reference to a Keychain account.
enum KeychainStore {
  /// Same service name as the desktop credential store; the account is the core's reference.
  static let service = "PureReader"

  private static func query(_ reference: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: reference,
    ]
  }

  /// Sync also runs shortly after the app moved to the background, so the item is readable
  /// after the first unlock of this device, and never migrates to another device in a backup.
  private static var accessible: CFString { kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly }

  static func read(_ reference: String) throws -> String {
    var query = query(reference)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecItemNotFound {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status),
                    userInfo: [NSLocalizedDescriptionKey: "Password is not stored on this device"])
    }
    guard status == errSecSuccess, let data = item as? Data, let secret = String(data: data, encoding: .utf8) else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status),
                    userInfo: [NSLocalizedDescriptionKey: "Cannot read the password from the device keychain"])
    }
    return secret
  }

  static func write(_ reference: String, secret: String) throws {
    let data = Data(secret.utf8)
    let attributes: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: accessible]
    var status = SecItemUpdate(query(reference) as CFDictionary, attributes as CFDictionary)
    if status == errSecItemNotFound {
      var insert = query(reference)
      insert.merge(attributes) { _, new in new }
      status = SecItemAdd(insert as CFDictionary, nil)
    }
    guard status == errSecSuccess else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status),
                    userInfo: [NSLocalizedDescriptionKey: "Cannot save the password to the device keychain"])
    }
  }

  /// Deleting an item that is already gone is success, like the desktop store.
  static func delete(_ reference: String) throws {
    let status = SecItemDelete(query(reference) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status),
                    userInfo: [NSLocalizedDescriptionKey: "Cannot delete the password from the device keychain"])
    }
  }

  // MARK: - Envelopes returned to the core (freed by Rust)

  static func envelope() -> String { "{\"ok\":true,\"value\":null}" }

  static func envelope(value: String) -> String {
    do { return "{\"ok\":true,\"value\":\(try json(value))}" }
    catch { return errorEnvelope("Cannot encode the stored password") }
  }

  static func errorEnvelope(_ message: String) -> String {
    // A fixed failure when the message itself cannot be encoded: never an empty success.
    (try? json(message)).map { "{\"ok\":false,\"error\":\($0)}" } ?? "{\"ok\":false,\"error\":\"Keychain error\"}"
  }

  /// One string as a JSON value. JSONEncoder writes top-level fragments; JSONSerialization
  /// refuses a bare string without `.fragmentsAllowed`, which used to turn passwords into "".
  static func json(_ text: String) throws -> String {
    let data = try JSONEncoder().encode(text)
    guard let encoded = String(data: data, encoding: .utf8) else {
      throw NSError(domain: NSOSStatusErrorDomain, code: 0,
                    userInfo: [NSLocalizedDescriptionKey: "Cannot encode text as JSON"])
    }
    return encoded
  }
}
