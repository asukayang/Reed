import ExpoModulesCore
import UIKit

/// iOS host of the reader core. JavaScript only sends commands and small JSON; books,
/// passwords and resource bytes stay native.
public final class PureReaderNativeModule: Module {
  private let host = ReaderHost()

  public func definition() -> ModuleDefinition {
    Name("PureReaderNative")

    Events("readerEvent")

    OnCreate {
      self.host.attach(self)
    }

    AsyncFunction("initialize") { (promise: Promise) in
      self.host.initialize(promise)
    }

    AsyncFunction("restartResources") { (promise: Promise) in
      self.host.restartResources(promise)
    }

    AsyncFunction("invoke") { (command: String, argsJson: String, promise: Promise) in
      self.host.invoke(command, argsJson: argsJson, promise: promise)
    }

    // Debug: engine pages are proxied from the developer's machine. Release: always false.
#if DEBUG
      AsyncFunction("configureDevelopmentAssets") { (origin: String?, promise: Promise) in
        self.host.configureDevelopmentAssets(origin, promise: promise)
      }
#else
      AsyncFunction("configureDevelopmentAssets") { (_: String?, promise: Promise) in
        promise.resolve(false)
      }
#endif

    // Returns { copied: string[], failed: { source: string, error: string }[] }.
    AsyncFunction("pickDocuments") { (directory: Bool, promise: Promise) in
      self.host.pickDocuments(directory: directory, promise: promise)
    }

    AsyncFunction("setForeground") { (active: Bool, promise: Promise) in
      self.host.setForeground(active, promise: promise)
    }

    OnAppEntersForeground {
      self.host.setForeground(true)
    }

    OnAppEntersBackground {
      self.host.setForeground(false)
    }

    OnDestroy {
      self.host.shutdown()
    }
  }
}

private final class ReaderHost: @unchecked Sendable {
  private let lock = NSLock()
  private let core = ReaderCore()
  private var server: LoopbackServer?
  private var router: ReaderResources?
  private var baseUrl: String?
  private weak var module: PureReaderNativeModule?
  /// JavaScript callers waiting for the single startup.
  private var starting: [(Result<String, Error>) -> Void] = []

  private static var support: URL {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
  }

  /// Everything the reader core owns lives under this folder, inside the app sandbox.
  static var dataRoot: URL { support.appendingPathComponent("pure-reader", isDirectory: true) }
  /// The core keeps the path it imports as the book's source, so picked books are copied under
  /// the core root: the same relative place after every app update or container move.
  static var importsRoot: URL { dataRoot.appendingPathComponent("imports", isDirectory: true) }

  private static var resourcesBundle: URL {
    Bundle.main.bundleURL.appendingPathComponent("PureReaderNativeResources.bundle", isDirectory: true)
  }

  // MARK: - Startup

  func attach(_ module: PureReaderNativeModule) {
    self.module = module
  }

  func initialize(_ promise: Promise) {
    lock.lock()
    if let baseUrl {
      lock.unlock()
      promise.resolve(["resourceBaseUrl": baseUrl])
      return
    }
    starting.append { result in
      switch result {
      case .success(let base): promise.resolve(["resourceBaseUrl": base])
      case .failure(let error): promise.reject(error)
      }
    }
    let first = starting.count == 1
    lock.unlock()
    guard first else { return }

    let deviceName = DeviceName.current
    let dataRoot = Self.dataRoot
    let server = LoopbackServer { [weak self] request, respond in
      self?.route(request, completion: respond)
    }
    self.server = server
    server.start { [weak self] result in
      guard let self else { return }
      switch result {
      case .failure(let error):
        self.startFailed(error)
      case .success(let port):
        let base = "http://127.0.0.1:\(port)"
        // The core expects the desktop form (origin with a trailing slash, like
        // http://reader.localhost/); JavaScript gets the same address without it.
        let baseJson = (try? KeychainStore.json(base + "/")) ?? "\"\""
        self.core.open(root: dataRoot, deviceName: deviceName, listener: { [weak self] name in
          DispatchQueue.main.async { self?.emit(name) }
        }) { result in
          switch result {
          case .failure(let error):
            self.startFailed(error)
          case .success:
            // Ready only when the core accepted the lifecycle state and the resource base:
            // each step checks its envelope instead of reporting ready after a failed setup.
            self.core.setForeground(self.core.isForeground) { lifecycle in
              switch lifecycle {
              case .failure(let error):
                self.startFailed(error)
              case .success:
                self.core.run("set_resource_base", argsJson: "{\"baseUrl\":\(baseJson)}") { configured in
                  switch configured {
                  case .failure(let error):
                    self.startFailed(error)
                  case .success:
                    self.lock.lock()
                    self.router = ReaderResources(bundleURL: Self.resourcesBundle, origin: base, core: self.core)
                    self.baseUrl = base
                    let waiters = self.starting
                    self.starting = []
                    self.lock.unlock()
                    for waiter in waiters { waiter(.success(base)) }
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  func restartResources(_ promise: Promise) {
    guard let server else { promise.reject("ERR_READER_SERVER", "Reader server unavailable"); return }
    server.start(rebind: true) { result in
      switch result {
      case .success: promise.resolve(nil)
      case .failure(let error): promise.reject(error)
      }
    }
  }

  private func emit(_ name: String) {
    module?.sendEvent("readerEvent", ["name": name])
  }

  private func startFailed(_ error: Error) {
    lock.lock()
    let waiters = starting
    starting = []
    lock.unlock()
    server?.stop()
    core.close()
    for waiter in waiters { waiter(.failure(error)) }
  }

  private func route(_ request: HTTPRequest, completion: @escaping (HTTPResponse) -> Void) {
    if request.method == "HEAD", request.rawPath == "/_reader-health" {
      completion(HTTPResponse(status: 204, headers: [("Cache-Control", "no-store")], body: Data()))
      return
    }
    lock.lock()
    let router = router
    lock.unlock()
    guard let router else {
      completion(.text(503, "Library not initialized"))
      return
    }
    router.handle(request, completion: completion)
  }

  // MARK: - Commands

#if DEBUG
  func configureDevelopmentAssets(_ origin: String?, promise: Promise) {
    lock.lock()
    let router = router
    lock.unlock()
    // JavaScript awaits initialize first; without the router nothing is served yet.
    promise.resolve(router?.setDevelopmentOrigin(origin) ?? false)
  }
#endif

  func invoke(_ command: String, argsJson: String, promise: Promise) {
    core.call(command, argsJson: argsJson) { result in
      switch result {
      case .success(let json):
        // Unchanged: no search and replace inside result JSON (titles and excerpts may hold URLs).
        promise.resolve(json)
      case .failure(let error):
        promise.reject(error)
      }
    }
  }

  func setForeground(_ active: Bool) {
    core.setForeground(active) { _ in }
  }

  func setForeground(_ active: Bool, promise: Promise) {
    core.setForeground(active) { result in
      switch result {
      case .success: promise.resolve(nil)
      case .failure(let error): promise.reject(error)
      }
    }
  }

  // MARK: - Import

  func pickDocuments(directory: Bool, promise: Promise) {
    DispatchQueue.main.async {
      DocumentPickerController.show(directory: directory) { [weak self] result in
        guard let self else { return }
        switch result {
        case .failure(let error):
          promise.reject(error)
        case .success(let urls):
          self.copyPicked(urls, promise: promise)
        }
      }
    }
  }

  private func copyPicked(_ urls: [URL], promise: Promise) {
    guard !urls.isEmpty else {
      promise.resolve(["copied": [[String]](), "failed": [[String: String]]()])
      return
    }
    DocumentImport.copy(urls, into: Self.importsRoot) { report in
      let failed = report.failed.map { ["source": $0.source, "error": $0.message] }
      promise.resolve(["copied": report.copied.map(\.path), "failed": failed])
    }
  }

  // MARK: - Shutdown

  func shutdown() {
    lock.lock()
    let waiters = starting
    starting = []
    baseUrl = nil
    router = nil
    lock.unlock()
    for waiter in waiters { waiter(.failure(ReaderCoreError.notOpen)) }
    core.close()
    server?.stop()
    server = nil
  }
}

private enum DeviceName {
  static var current: String {
    if Thread.isMainThread { return UIDevice.current.name }
    return DispatchQueue.main.sync { UIDevice.current.name }
  }
}
