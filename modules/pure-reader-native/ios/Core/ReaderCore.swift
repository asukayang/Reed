import Foundation

/// Owned by `ReaderCore`; the Rust side only sees the opaque pointer in `ctx`.
final class CoreContext {
  /// Both closures are read from Rust worker threads; the lock only guards the swap at open.
  private let lock = NSLock()
  private var storedOnEvent: (String) -> Void = { _ in }
  private var storedSecret: (String, String, String?) -> String = { _, _, _ in
    "{\"ok\":false,\"error\":\"Reader core is not open\"}"
  }

  var onEvent: (String) -> Void {
    get {
      lock.lock()
      defer { lock.unlock() }
      return storedOnEvent
    }
    set {
      lock.lock()
      storedOnEvent = newValue
      lock.unlock()
    }
  }

  var secret: (String, String, String?) -> String {
    get {
      lock.lock()
      defer { lock.unlock() }
      return storedSecret
    }
    set {
      lock.lock()
      storedSecret = newValue
      lock.unlock()
    }
  }
}

struct CoreEnvelope {
  let ok: Bool
  let value: Any?
  let error: String?

  static func parse(_ json: String) -> CoreEnvelope? {
    guard let data = json.data(using: .utf8),
          let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
      return nil
    }
    return CoreEnvelope(
      ok: object["ok"] as? Bool ?? false,
      value: object["value"],
      error: object["error"] as? String
    )
  }

  var failure: Error {
    ReaderCoreError.core(error ?? "Unknown reader core error")
  }
}

enum ReaderCoreError: Error, LocalizedError {
  case core(String)
  case notOpen
  case badResponse(String)

  var errorDescription: String? {
    switch self {
    case .core(let message): return message
    case .notOpen: return "Reader core is not initialized"
    case .badResponse(let detail): return "Invalid reader core response: \(detail)"
    }
  }
}

/// One open reader core. Every call runs on `queue`, so SQLite, hashing and network work
/// never runs on the main thread or the JavaScript thread.
final class ReaderCore: @unchecked Sendable {
  typealias EventListener = (String) -> Void

  private let queue = DispatchQueue(label: "pure-reader.core", qos: .userInitiated)
  /// Book bytes may be served while a long command (download, sync) holds `queue`.
  private let resourceQueue = DispatchQueue(label: "pure-reader.resources", qos: .userInitiated, attributes: .concurrent)
  /// At most this many resources are read and held in memory at the same time.
  private let resourceSlots = DispatchSemaphore(value: 4)
  /// Commands that may wait on a book download or a WebDAV server. They run concurrently so
  /// that progress, bookmarks, status reads and cancel_download stay reachable on `queue`.
  private static let longRunningCommands: Set<String> = [
    "ensure_book", "import_paths", "refresh_book_sync", "set_sync_target", "sync_now", "sync_library",
    "set_library_enabled", "test_dav_source", "browse_dav", "start_download", "retry_download",
  ]
  private let workQueue = DispatchQueue(label: "pure-reader.work", qos: .userInitiated, attributes: .concurrent)
  private let workSlots = DispatchSemaphore(value: 4)
  private let context = CoreContext()
  private var contextPointer: UnsafeMutableRawPointer?
  /// Read from the concurrent resource queue while `queue` may be closing, hence the lock.
  private let handleLock = NSLock()
  private var storedHandle: UInt64 = 0
  private var foreground = true

  /// The lifecycle state to apply as soon as the core is open.
  var isForeground: Bool {
    handleLock.lock()
    defer { handleLock.unlock() }
    return foreground
  }

  private var handle: UInt64 {
    get {
      handleLock.lock()
      defer { handleLock.unlock() }
      return storedHandle
    }
    set {
      handleLock.lock()
      storedHandle = newValue
      handleLock.unlock()
    }
  }

  var isOpen: Bool { handle != 0 }

  init() {
    contextPointer = Unmanaged.passRetained(context).toOpaque()
    context.secret = { [weak self] operation, reference, value in
      self?.readSecret(operation: operation, reference: reference, value: value)
        ?? "{\"ok\":false,\"error\":\"Reader core is closing\"}"
    }
  }

  deinit {
    closeSync()
    if let pointer = contextPointer {
      Unmanaged<CoreContext>.fromOpaque(pointer).release()
    }
  }

  func open(root: URL, deviceName: String, listener: @escaping EventListener, completion: @escaping (Result<Void, Error>) -> Void) {
    context.onEvent = listener
    queue.async { [self] in
      let result = Result {
        try openSync(root: root, deviceName: deviceName)
        try setForegroundSync(isForeground)
      }
      completion(result)
    }
  }

  func call(_ command: String, argsJson: String, completion: @escaping (Result<String, Error>) -> Void) {
    // The core is thread-safe; a long command must not hold up the short local ones.
    let longRunning = Self.longRunningCommands.contains(command)
    let target = longRunning ? workQueue : queue
    target.async { [self] in
      if longRunning { workSlots.wait() }
      defer { if longRunning { workSlots.signal() } }
      completion(Result { try callSync(command, argsJson: argsJson) })
    }
  }

  func setForeground(_ active: Bool, completion: @escaping (Result<Void, Error>) -> Void) {
    handleLock.lock()
    foreground = active
    handleLock.unlock()
    queue.async { [self] in completion(Result { try setForegroundSync(active) }) }
  }

  /// Runs `command` and fails unless the core answers with an ok envelope.
  func run(_ command: String, argsJson: String, completion: @escaping (Result<Void, Error>) -> Void) {
    queue.async { [self] in
      completion(Result {
        guard isOpen, let json = pr_call(handle, command, argsJson) else { throw ReaderCoreError.notOpen }
        try check(json)
      })
    }
  }

  /// Serves one book resource. The core answers with status, headers and bytes; nothing is
  /// base64 encoded on the way to the page.
  func resource(requestJson: String, completion: @escaping (Result<CoreResource, Error>) -> Void) {
    resourceQueue.async { [self] in
      resourceSlots.wait()
      defer { resourceSlots.signal() }
      completion(Result { try resourceSync(requestJson) })
    }
  }

  func close(completion: (() -> Void)? = nil) {
    queue.async { [self] in
      closeSync()
      completion?()
    }
  }

  // MARK: - Private, queue-confined

  private func openSync(root: URL, deviceName: String) throws {
    if isOpen { return }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let json = root.path.withCString { rootPath in
      deviceName.withCString { name in
        pr_open(rootPath, name, readerEventTrampoline, readerSecretTrampoline, contextPointer)
      }
    }
    let envelope = try take(json)
    guard envelope.ok, let value = envelope.value as? NSNumber else { throw envelope.failure }
    handle = value.uint64Value
  }

  private func callSync(_ command: String, argsJson: String) throws -> String {
    guard isOpen, let json = pr_call(handle, command, argsJson) else { throw ReaderCoreError.notOpen }
    return try takeString(json)
  }

  private func setForegroundSync(_ active: Bool) throws {
    guard isOpen, let json = pr_set_foreground(handle, active ? 1 : 0) else { throw ReaderCoreError.notOpen }
    try check(json)
  }

  private func resourceSync(_ requestJson: String) throws -> CoreResource {
    guard isOpen, let pointer = pr_resource(handle, requestJson) else { throw ReaderCoreError.notOpen }
    defer { pr_resource_free(pointer) }
    let status = Int(pointer.pointee.status)
    guard status > 0 else { throw ReaderCoreError.badResponse("resource status \(status)") }
    var headers: [(String, String)] = []
    if let headersJson = pointer.pointee.headers_json {
      let text = String(cString: headersJson)
      if let data = text.data(using: .utf8),
         let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
        for (name, value) in object {
          if let value = value as? String { headers.append((name, value)) }
        }
      }
    }
    let body: Data
    if let data = pointer.pointee.data, pointer.pointee.length > 0 {
      body = Data(bytes: data, count: pointer.pointee.length)
    } else {
      body = Data()
    }
    return CoreResource(status: status, headers: headers, body: body)
  }

  private func closeSync() {
    if isOpen {
      pr_close(handle)
      handle = 0
    }
  }

  private func take(_ json: UnsafeMutablePointer<CChar>?) throws -> CoreEnvelope {
    guard let json else { throw ReaderCoreError.badResponse("null string") }
    defer { pr_string_free(json) }
    guard let envelope = CoreEnvelope.parse(String(cString: json)) else {
      throw ReaderCoreError.badResponse("not a JSON envelope")
    }
    return envelope
  }

  private func takeString(_ json: UnsafeMutablePointer<CChar>?) throws -> String {
    guard let json else { throw ReaderCoreError.badResponse("null string") }
    defer { pr_string_free(json) }
    return String(cString: json)
  }

  private func check(_ json: UnsafeMutablePointer<CChar>?) throws {
    let envelope = try take(json)
    guard envelope.ok else { throw envelope.failure }
  }

  private func readSecret(operation: String, reference: String, value: String?) -> String {
    do {
      switch operation {
      case "get":
        return KeychainStore.envelope(value: try KeychainStore.read(reference))
      case "set":
        try KeychainStore.write(reference, secret: value ?? "")
        return KeychainStore.envelope()
      case "delete":
        try KeychainStore.delete(reference)
        return KeychainStore.envelope()
      default:
        // Never log the operation arguments: the value is a password.
        return "{\"ok\":false,\"error\":\"Unsupported secret operation\"}"
      }
    } catch {
      return KeychainStore.errorEnvelope((error as NSError).localizedDescription)
    }
  }
}

struct CoreResource {
  let status: Int
  let headers: [(String, String)]
  let body: Data
}

// MARK: - C trampolines (no captures: only free functions can become C pointers)

private func readerEventTrampoline(_ ctx: UnsafeMutableRawPointer?, _ name: UnsafePointer<CChar>?) {
  guard let ctx, let name else { return }
  let context = Unmanaged<CoreContext>.fromOpaque(ctx).takeUnretainedValue()
  context.onEvent(String(cString: name))
}

private func readerSecretTrampoline(
  _ ctx: UnsafeMutableRawPointer?,
  _ operation: UnsafePointer<CChar>?,
  _ reference: UnsafePointer<CChar>?,
  _ value: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar>? {
  guard let ctx, let operation, let reference else { return nil }
  let context = Unmanaged<CoreContext>.fromOpaque(ctx).takeUnretainedValue()
  let json = context.secret(
    String(cString: operation),
    String(cString: reference),
    value.map { String(cString: $0) }
  )
  return strdup(json)
}
