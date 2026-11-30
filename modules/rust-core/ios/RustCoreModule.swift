import ExpoModulesCore
#if canImport(GrytFFI)
@_implementationOnly import GrytFFI
#endif

public final class RustCoreModule: Module {
  private let queue = DispatchQueue(label: "chat.gryt.rust-core")
  #if canImport(GrytFFI)
  private var sessions: [String: (session: OpaquePointer, sink: Unmanaged<Sink>)] = [:]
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

    Function("open") { (id: String) -> Bool in
      self.queue.sync { self.open(id) }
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

  private func open(_ id: String) -> Bool {
    guard sessions[id] == nil, let session = gryt_session_new("{}", nil) else { return false }
    let sink = Unmanaged.passRetained(Sink(id: id, module: self))
    gryt_session_set_event_callback(session, { context, json in
      guard let context, let json else { return }
      let sink = Unmanaged<Sink>.fromOpaque(context).takeUnretainedValue()
      sink.module?.sendEvent("onEvent", ["id": sink.id, "json": String(cString: json)])
    }, sink.toOpaque())
    sessions[id] = (session, sink)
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
  private func open(_ id: String) -> Bool { false }
  private func send(_ id: String, _ json: String) -> Bool { false }
  private func close(_ id: String) {}
  private func closeAll() {}
  #endif
}
