import CryptoKit
import ExpoModulesCore
#if canImport(GrytFFI)
@_implementationOnly import GrytFFI
#endif

public final class RustCoreModule: Module {
  private let queue = DispatchQueue(label: "chat.gryt.rust-core")
  #if canImport(GrytFFI)
  private var sessions: [String: (session: OpaquePointer, sink: Unmanaged<Sink>, store: Store?)] = [:]
  #endif

  public func definition() -> ModuleDefinition {
    Name("RustCore")

    Events("onEvent")

    Function("isAvailable") { () -> Bool in
      #if canImport(GrytFFI)
      return true
      #else
      return false
      #endif
    }

    Function("open") { (id: String, seedHex: String?) -> Bool in
      self.queue.sync { self.open(id, seedHex) }
    }

    Function("send") { (id: String, json: String) -> Bool in
      self.queue.sync { self.send(id, json) }
    }

    Function("close") { (id: String) in
      self.queue.sync { self.close(id) }
    }

    OnDestroy {
      self.queue.sync { self.closeAll() }
    }
  }

  #if canImport(GrytFFI)
  private final class Sink {
    let id: String
    weak var module: RustCoreModule?

    init(id: String, module: RustCoreModule) {
      self.id = id
      self.module = module
    }
  }

  private final class Store {
    let dir: URL
    let seed: [UInt8]

    init?(seedHex: String) {
      let hex = Array(seedHex.utf8)
      guard hex.count == 64 else { return nil }
      var seed = [UInt8]()
      for i in stride(from: 0, to: 64, by: 2) {
        guard let byte = UInt8(String(decoding: hex[i..<i + 2], as: UTF8.self), radix: 16) else { return nil }
        seed.append(byte)
      }
      guard var dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?.appendingPathComponent("rust-core", isDirectory: true),
            (try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)) != nil else { return nil }
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? dir.setResourceValues(values)
      self.dir = dir
      self.seed = seed
    }

    // The file name is a hash of the key, so no key can name a path outside dir.
    func url(_ key: UnsafePointer<CChar>) -> URL {
      let name = SHA256.hash(data: Data(String(cString: key).utf8)).map { String(format: "%02x", $0) }.joined()
      return dir.appendingPathComponent(name)
    }

    // The file a key was kept in before it was hashed: a regular file inside dir that isn't another key's hashed file.
    func legacy(_ key: UnsafePointer<CChar>) -> URL? {
      let root = dir.standardizedFileURL.path + "/"
      let url = dir.appendingPathComponent(String(cString: key)).standardizedFileURL
      var isDir: ObjCBool = false
      let file = FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) && !isDir.boolValue
      let hashed = url.deletingLastPathComponent().path + "/" == root && url.lastPathComponent.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil
      return url.path.hasPrefix(root) && file && !hashed ? url : nil
    }

    func migrate(_ key: UnsafePointer<CChar>) {
      let url = url(key)
      guard !FileManager.default.fileExists(atPath: url.path), let old = legacy(key) else { return }
      try? FileManager.default.moveItem(at: old, to: url)
    }

    func remove(_ url: URL) -> Bool {
      guard FileManager.default.fileExists(atPath: url.path) else { return true }
      return (try? FileManager.default.removeItem(at: url)) != nil
    }

    static func of(_ ctx: UnsafeMutableRawPointer?) -> Store {
      Unmanaged<Store>.fromOpaque(ctx!).takeUnretainedValue()
    }

    var callbacks: GrytStorage {
      GrytStorage(
        ctx: Unmanaged.passUnretained(self).toOpaque(),
        get: { ctx, key, out in
          guard let key else { return -1 }
          let store = Store.of(ctx)
          store.migrate(key)
          let hashed = store.url(key)
          // A move that failed still reads the old file, so a stuck migration isn't a missing key.
          guard let url = FileManager.default.fileExists(atPath: hashed.path) ? hashed : store.legacy(key) else { return 0 }
          guard let data = try? Data(contentsOf: url) else { return -1 }
          data.withUnsafeBytes { gryt_value_set(out, $0.bindMemory(to: UInt8.self).baseAddress, data.count) }
          return 0
        },
        put: { ctx, key, bytes, len in
          guard let key else { return -1 }
          let store = Store.of(ctx)
          let url = store.url(key)
          let data = bytes.map { Data(bytes: $0, count: len) } ?? Data()
          do {
            try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            if let old = store.legacy(key) { _ = store.remove(old) }
            return 0
          } catch {
            return -1
          }
        },
        delete_key: { ctx, key in
          guard let key else { return -1 }
          let store = Store.of(ctx)
          let gone = store.remove(store.url(key))
          let oldGone = store.legacy(key).map(store.remove) ?? true
          return gone && oldGone ? 0 : -1
        },
        get_seed: { ctx, out in
          Store.of(ctx).seed.withUnsafeBufferPointer { gryt_value_set(out, $0.baseAddress, $0.count) }
          return 0
        },
        put_seed: { _, _, _ in -1 }
      )
    }
  }

  private func open(_ id: String, _ seedHex: String?) -> Bool {
    guard sessions[id] == nil else { return false }
    let store = seedHex.flatMap(Store.init(seedHex:))
    if seedHex != nil && store == nil { return false }
    let made: OpaquePointer?
    if var callbacks = store?.callbacks {
      made = gryt_session_new("{}", &callbacks)
    } else {
      made = gryt_session_new("{}", nil)
    }
    guard let session = made else { return false }
    let sink = Unmanaged.passRetained(Sink(id: id, module: self))
    gryt_session_set_event_callback(session, { context, json in
      guard let context, let json else { return }
      let sink = Unmanaged<Sink>.fromOpaque(context).takeUnretainedValue()
      sink.module?.sendEvent("onEvent", ["id": sink.id, "json": String(cString: json)])
    }, sink.toOpaque())
    sessions[id] = (session, sink, store)
    return true
  }

  private func send(_ id: String, _ json: String) -> Bool {
    guard let session = sessions[id]?.session else { return false }
    return gryt_session_send_json(session, json) == 0
  }

  private func close(_ id: String) {
    guard let entry = sessions.removeValue(forKey: id) else { return }
    gryt_session_free(entry.session)
    entry.sink.release()
  }

  private func closeAll() {
    for id in Array(sessions.keys) { close(id) }
  }
  #else
  private func open(_ id: String, _ seedHex: String?) -> Bool { false }
  private func send(_ id: String, _ json: String) -> Bool { false }
  private func close(_ id: String) {}
  private func closeAll() {}
  #endif
}
