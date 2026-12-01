import ExpoModulesCore
import Security

/* The seed as a synchronizable keychain item (GRYT-1879): iCloud Keychain carries it, end to end
   encrypted, to the user's other Apple devices. Synchronizable items can't be ThisDeviceOnly. */
public class SyncedSeedModule: Module {
  private let service = "chat.gryt.identity"
  private let account = "seed"

  private func query() -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecAttrSynchronizable as String: kCFBooleanTrue as Any,
    ]
  }

  public func definition() -> ModuleDefinition {
    Name("SyncedSeed")

    AsyncFunction("read") { () -> String? in
      var q = query()
      q[kSecReturnData as String] = kCFBooleanTrue
      q[kSecMatchLimit as String] = kSecMatchLimitOne
      var item: CFTypeRef?
      let status = SecItemCopyMatching(q as CFDictionary, &item)
      if status == errSecItemNotFound { return nil }
      guard status == errSecSuccess, let data = item as? Data, let text = String(data: data, encoding: .utf8) else {
        throw ReadFailed(status: status)
      }
      return text
    }

    AsyncFunction("write") { (value: String) -> Bool in
      let data = Data(value.utf8)
      let attributes: [String: Any] = [
        kSecValueData as String: data,
        kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
      ]
      let updated = SecItemUpdate(query() as CFDictionary, attributes as CFDictionary)
      if updated == errSecSuccess { return true }
      guard updated == errSecItemNotFound else { return false }
      var add = query()
      add.merge(attributes) { _, new in new }
      return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }
  }
}

struct ReadFailed: Error, CustomStringConvertible {
  let status: OSStatus
  var description: String { "The keychain couldn't read the synced seed (\(status))." }
}
