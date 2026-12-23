import Foundation

/// Routes the loopback server. The engine pages and their scripts come from the bundled
/// resources; every other path belongs to a book and is answered by the reader core.
final class ReaderResources: @unchecked Sendable {
  private let bundleURL: URL
  private let origin: String
  private let core: ReaderCore
#if DEBUG
  private let development = DevelopmentAssetProxy()
#endif

  /// Paths under these mounts are served from the bundled reader pages.
  private static let engineMounts = ["reader", "pdf"]

  init(bundleURL: URL, origin: String, core: ReaderCore) {
    self.bundleURL = bundleURL
    self.origin = origin
    self.core = core
  }

  func handle(_ request: HTTPRequest, completion: @escaping (HTTPResponse) -> Void) {
    guard request.method == "GET" || request.method == "HEAD" else {
      completion(HTTPResponse(status: 405, headers: [("Allow", "GET, HEAD")], body: Data()))
      return
    }
    let components = Self.components(request.rawPath)
    if let components, let mount = components.first, Self.engineMounts.contains(mount) {
#if DEBUG
      // Debug only: engine pages come from the developer's machine while an origin is set.
      if development.isActive {
        development.handle(request, pageOrigin: origin, completion: completion)
        return
      }
#endif
      completion(Self.serve(request, mount: mount, rest: Array(components.dropFirst()),
                            bundleURL: bundleURL, origin: origin))
      return
    }
    serveBook(request, completion: completion)
  }

#if DEBUG
  /// Points the engine pages at a developer machine; nil restores the bundled resources.
  func setDevelopmentOrigin(_ origin: String?) -> Bool {
    development.configure(origin)
  }
#endif

  // MARK: - Bundled engine pages

  private static func serve(_ request: HTTPRequest, mount: String, rest: [String], bundleURL: URL, origin: String) -> HTTPResponse {
    let isPage = rest.last.map { $0.lowercased().hasSuffix(".html") } ?? true
    let file = rest.isEmpty ? bundleURL.appendingPathComponent(mount).appendingPathComponent("index.html")
      : rest.reduce(bundleURL.appendingPathComponent(mount)) { $0.appendingPathComponent($1) }
    guard FileManager.default.fileExists(atPath: file.path), !file.hasDirectoryPath else {
      return .text(404, "Reader resource not found")
    }
    var headers: [(String, String)] = [
      ("Content-Type", Self.content_type(file.pathExtension)),
      ("Cache-Control", "no-cache"),
      ("X-Content-Type-Options", "nosniff"),
    ]
    if isPage {
      // Same shape as the desktop engine page: scripts only from itself, book data only from
      // this loopback origin. The page's own <meta> policy stays in force as well.
      headers.append(("Content-Security-Policy", Self.pagePolicy(origin)))
    }
    let body: Data
    if request.method == "HEAD" {
      do {
        let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
        guard let size = attributes[.size] as? NSNumber else { return .text(500, "Cannot inspect the bundled reader resource") }
        headers.append(("Content-Length", size.stringValue))
      } catch { return .text(500, "Cannot inspect the bundled reader resource") }
      body = Data()
    } else {
      do {
        body = try Data(contentsOf: file, options: .alwaysMapped)
      } catch {
        // A bundled page that cannot be read is a real failure, not an empty 200.
        return .text(500, "Cannot read the bundled reader resource")
      }
    }
    return HTTPResponse(status: 200, headers: headers, body: body)
  }

  /// The engine page policy: everything from this loopback origin only. Debug proxying keeps
  /// it unchanged, so a proxied page gains no access to the developer machine.
  static func pagePolicy(_ origin: String) -> String {
    "default-src 'self' blob: data:; script-src 'self'; style-src 'self' 'unsafe-inline' blob:; "
      + "connect-src 'self' \(origin); img-src 'self' blob: data:; font-src 'self' blob: data:; "
      + "worker-src 'self' blob:; frame-src blob:; object-src 'none'; base-uri 'none'"
  }

  private static func components(_ rawPath: String) -> [String]? {
    guard let decoded = rawPath.removingPercentEncoding else { return nil }
    var result: [String] = []
    for component in decoded.split(separator: "/", omittingEmptySubsequences: true) {
      // One path component may still carry an escaped slash (%2F); that stays part of the name.
      let name = String(component)
      if name == "." || name == ".." || name.contains("\0") { return nil }
      result.append(name)
    }
    return result
  }

  private static func content_type(_ ext: String) -> String {
    switch ext.lowercased() {
    case "html": return "text/html; charset=utf-8"
    case "js", "mjs": return "text/javascript; charset=utf-8"
    case "css": return "text/css; charset=utf-8"
    case "json": return "application/json; charset=utf-8"
    case "svg": return "image/svg+xml"
    case "png": return "image/png"
    case "jpg", "jpeg": return "image/jpeg"
    case "gif": return "image/gif"
    case "webp": return "image/webp"
    case "woff": return "font/woff"
    case "woff2": return "font/woff2"
    case "ttf": return "font/ttf"
    case "otf": return "font/otf"
    case "wasm": return "application/wasm"
    default: return "application/octet-stream"
    }
  }

  // MARK: - Book resources (reader core)

  private func serveBook(_ request: HTTPRequest, completion: @escaping (HTTPResponse) -> Void) {
    // A page on another origin never gets book bytes, even on this device.
    if let source = request.header("origin"), source != origin {
      completion(.text(403, "Origin not allowed"))
      return
    }
    var ask: [String: Any] = [
      "method": request.method,
      "path": request.rawPath,
      "origin": origin,
    ]
    ask["query"] = request.rawQuery ?? NSNull()
    ask["range"] = request.header("range") ?? NSNull()
    guard JSONSerialization.isValidJSONObject(ask),
          let data = try? JSONSerialization.data(withJSONObject: ask),
          let json = String(data: data, encoding: .utf8) else {
      completion(.text(400, "Invalid resource request"))
      return
    }
    core.resource(requestJson: json) { result in
      let response: HTTPResponse
      switch result {
      case .success(let resource):
        // Book content stays inert: no script, no nested frame, and images/fonts only from
        // blobs or this origin. This is the desktop resource policy with its host replaced.
        let policy = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline' \(self.origin); "
          + "img-src data: blob: \(self.origin); font-src data: blob: \(self.origin); "
          + "object-src 'none'; base-uri 'none'; sandbox allow-same-origin"
        var headers = resource.headers.filter { $0.0.lowercased() != "content-security-policy" }
        headers.append(("Content-Security-Policy", policy))
        headers.append(("Access-Control-Allow-Origin", self.origin))
        headers.append(("Access-Control-Expose-Headers", "Accept-Ranges, Content-Range, Content-Length"))
        headers.append(("Vary", "Origin"))
        headers.append(("X-Content-Type-Options", "nosniff"))
        response = HTTPResponse(status: resource.status, headers: headers,
                                body: request.method == "HEAD" ? Data() : resource.body)
      case .failure(let error):
        response = .text(503, (error as NSError).localizedDescription)
      }
      completion(response)
    }
  }
}
