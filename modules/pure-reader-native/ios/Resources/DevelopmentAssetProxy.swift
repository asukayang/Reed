#if DEBUG
import Foundation

/// Debug builds only. While an origin is set, the engine pages (/reader, /pdf) are fetched
/// from the developer's machine instead of the bundled resources, so a rebuild is not
/// needed for every page change. Books, images and PDF bytes never go through here: they
/// stay on the reader core and this loopback origin.
final class DevelopmentAssetProxy: @unchecked Sendable {
  /// The PC origin without a trailing slash, or nil when the bundled resources are served.
  private var origin: String?
  private let lock = NSLock()
  private let session: URLSession

  init() {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 10
    configuration.timeoutIntervalForResource = 30
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.httpCookieAcceptPolicy = .never
    session = URLSession(configuration: configuration)
  }

  /// Accepts "http://host[:port]" only. An origin that is not shaped like that changes nothing
  /// and reports false; nil goes back to the bundled resources and reports true.
  func configure(_ raw: String?) -> Bool {
    guard let raw else {
      lock.lock()
      origin = nil
      lock.unlock()
      return true
    }
    guard let origin = Self.normalize(raw) else { return false }
    lock.lock()
    self.origin = origin
    lock.unlock()
    return true
  }

  var isActive: Bool {
    lock.lock()
    defer { lock.unlock() }
    return origin != nil
  }

  func handle(_ request: HTTPRequest, pageOrigin: String, completion: @escaping (HTTPResponse) -> Void) {
    lock.lock()
    let origin = origin
    lock.unlock()
    guard let origin, let url = URL(string: origin + request.target) else {
      completion(.text(503, "Development assets are not configured"))
      return
    }
    // The target keeps its own path and query; ReaderResources has already rejected
    // "." and ".." components, so nothing can climb out of the mount.
    var upstream = URLRequest(url: url)
    upstream.httpMethod = request.method
    session.dataTask(with: upstream) { data, response, error in
      if let error {
        completion(.text(503, "Development assets unreachable: \(error.localizedDescription)"))
        return
      }
      guard let http = response as? HTTPURLResponse else {
        completion(.text(503, "Development assets returned no HTTP response"))
        return
      }
      // Same rule as the bundled pages: the last path component ends in .html.
      let isPage = request.rawPath.split(separator: "/", omittingEmptySubsequences: true)
        .last.map { $0.lowercased().hasSuffix(".html") } ?? true
      var headers: [(String, String)] = [("Cache-Control", "no-store")]
      if let type = http.value(forHTTPHeaderField: "Content-Type") {
        headers.insert(("Content-Type", type), at: 0)
      }
      headers.append(("X-Content-Type-Options", "nosniff"))
      if isPage {
        headers.append(("Content-Security-Policy", ReaderResources.pagePolicy(pageOrigin)))
      }
      if request.method == "HEAD" {
        // The real size of the upstream body: LoopbackServer keeps a preset Content-Length.
        if let length = http.value(forHTTPHeaderField: "Content-Length") {
          headers.append(("Content-Length", length))
        } else if http.expectedContentLength >= 0 {
          headers.append(("Content-Length", String(http.expectedContentLength)))
        } else {
          headers.append(("Content-Length", String(data?.count ?? 0)))
        }
      }
      completion(HTTPResponse(status: http.statusCode, headers: headers,
                              body: request.method == "HEAD" ? Data() : (data ?? Data())))
    }.resume()
  }

  private static func normalize(_ raw: String) -> String? {
    guard let parts = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
          let scheme = parts.scheme?.lowercased(), scheme == "http" || scheme == "https",
          let host = parts.percentEncodedHost, !host.isEmpty,
          parts.percentEncodedPath.isEmpty || parts.percentEncodedPath == "/",
          parts.query == nil, parts.fragment == nil,
          parts.user == nil, parts.password == nil else { return nil }
    var origin = "\(scheme)://\(host)"
    if let port = parts.port { origin += ":\(port)" }
    return origin
  }
}
#endif
