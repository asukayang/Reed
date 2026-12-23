import Foundation
import Network

struct HTTPRequest {
  let method: String
  /// The request target in origin form: the path still percent-encoded, plus the raw query.
  let target: String
  let headers: [String: String]

  func header(_ name: String) -> String? {
    headers[name.lowercased()]
  }

  var rawPath: String {
    let end = target.firstIndex(of: "?") ?? target.endIndex
    return String(target[target.startIndex..<end])
  }

  var rawQuery: String? {
    guard let start = target.firstIndex(of: "?") else { return nil }
    let value = String(target[target.index(after: start)...])
    return value.isEmpty ? nil : value
  }
}

struct HTTPResponse {
  var status: Int
  var headers: [(String, String)]
  var body: Data

  static func text(_ status: Int, _ message: String) -> HTTPResponse {
    HTTPResponse(status: status, headers: [("Content-Type", "text/plain; charset=utf-8")],
                 body: Data(message.utf8))
  }
}

/// HTTP/1.1 server bound to 127.0.0.1 on a system-chosen port. It only ever serves the
/// reader pages running inside the app's own web view; nothing listens on other interfaces.
final class LoopbackServer: @unchecked Sendable {
  typealias Handler = (HTTPRequest, @escaping (HTTPResponse) -> Void) -> Void

  private let queue = DispatchQueue(label: "pure-reader.resources", qos: .userInitiated)
  private let handler: Handler
  private var listener: NWListener?
  private var connections = Set<ConnectionBox>()
  private var port: UInt16 = 0

  init(handler: @escaping Handler) {
    self.handler = handler
  }

  /// Resolves once the listener is bound, with the port or the reason it could not start.
  func start(rebind: Bool = false, completion: @escaping (Result<UInt16, Error>) -> Void) {
    queue.async { [self] in
      // WebView, manifest and existing cover URLs must keep the same origin after suspension.
      if rebind {
        listener?.cancel()
        listener = nil
        for box in connections { box.value.cancel() }
        connections.removeAll()
      }
      guard listener == nil else {
        completion(.success(port))
        return
      }
      let parameters = NWParameters.tcp
      let endpointPort = NWEndpoint.Port(rawValue: port) ?? .any
      parameters.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: endpointPort)
      parameters.allowLocalEndpointReuse = true
      guard let created = try? NWListener(using: parameters) else {
        completion(.failure(ServerError("Cannot create the local reader server")))
        return
      }
      let reported = Reported()
      created.newConnectionHandler = { [weak self] connection in
        self?.accept(connection)
      }
      created.stateUpdateHandler = { [weak self, weak created] state in
        guard let created, self?.listener === created else { return }
        switch state {
        case .ready:
          let chosen = created.port?.rawValue ?? 0
          guard chosen != 0 else {
            created.cancel()
            reported.once { completion(.failure(ServerError("The local reader server got no port"))) }
            return
          }
          self?.port = chosen
          reported.once { completion(.success(chosen)) }
        case .failed(let error):
          self?.listener = nil
          reported.once { completion(.failure(error)) }
        default:
          break
        }
      }
      listener = created
      created.start(queue: queue)
      queue.asyncAfter(deadline: .now() + 5) { [weak self, weak created] in
        guard let created, self?.listener === created else { return }
        reported.once {
          self?.listener = nil
          created.cancel()
          completion(.failure(ServerError("Local reader server startup timed out")))
        }
      }
    }
  }

  func stop() {
    queue.async { [self] in
      listener?.cancel()
      listener = nil
      port = 0
      let open = connections
      connections.removeAll()
      for box in open { box.value.cancel() }
    }
  }

  private func accept(_ connection: NWConnection) {
    let box = ConnectionBox(connection)
    connections.insert(box)
    connection.stateUpdateHandler = { [weak self, weak box] state in
      switch state {
      case .failed, .cancelled:
        if let box { self?.connections.remove(box) }
      default:
        break
      }
    }
    connection.start(queue: queue)
    receive(connection, buffer: Data())
  }

  private func receive(_ connection: NWConnection, buffer: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 256 * 1024) { [weak self] data, _, isComplete, error in
      guard let self else {
        connection.cancel()
        return
      }
      var buffer = buffer
      if let data { buffer.append(data) }
      if error != nil || (isComplete && buffer.isEmpty) {
        connection.cancel()
        return
      }
      if let parsed = Self.parse(buffer) {
        let keepsOpen = parsed.request.header("connection")?.lowercased() != "close"
        self.handler(parsed.request) { response in
          self.send(connection, response: response, keepsOpen: keepsOpen) {
            if keepsOpen {
              self.receive(connection, buffer: parsed.rest)
            } else {
              connection.cancel()
            }
          }
        }
      } else if isComplete || buffer.count > 64 * 1024 {
        self.send(connection, response: .text(400, "Malformed request"), keepsOpen: false) {
          connection.cancel()
        }
      } else {
        self.receive(connection, buffer: buffer)
      }
    }
  }

  private func send(_ connection: NWConnection, response: HTTPResponse, keepsOpen: Bool, then: @escaping () -> Void) {
    var head = "HTTP/1.1 \(response.status) \(Self.reason(response.status))\r\n"
    var headers = response.headers
    headers.append(("Connection", keepsOpen ? "keep-alive" : "close"))
    if !headers.contains(where: { $0.0.lowercased() == "content-length" }) {
      // Every persistent response needs a boundary, including nonempty engine modules.
      // Preserve explicit HEAD/Range lengths even though those responses can have no body.
      headers.append(("Content-Length", String(response.body.count)))
    }
    for (name, value) in headers {
      head += "\(name): \(value)\r\n"
    }
    head += "\r\n"
    var outgoing = Data(head.utf8)
    outgoing.append(response.body)
    connection.send(content: outgoing, contentContext: keepsOpen ? .defaultMessage : .finalMessage,
                    completion: .contentProcessed { _ in then() })
  }

  private static func reason(_ status: Int) -> String {
    switch status {
    case 200: return "OK"
    case 204: return "No Content"
    case 206: return "Partial Content"
    case 304: return "Not Modified"
    case 400: return "Bad Request"
    case 403: return "Forbidden"
    case 404: return "Not Found"
    case 405: return "Method Not Allowed"
    case 413: return "Payload Too Large"
    case 416: return "Range Not Satisfiable"
    case 500: return "Internal Server Error"
    case 503: return "Service Unavailable"
    default: return "Status"
    }
  }

  /// Returns a request once its head and its declared body are fully buffered, plus what
  /// belongs to the next request on the same connection.
  private static func parse(_ buffer: Data) -> (request: HTTPRequest, rest: Data)? {
    guard let headEnd = buffer.range(of: Data("\r\n\r\n".utf8)) else { return nil }
    guard let head = String(data: buffer[buffer.startIndex..<headEnd.lowerBound], encoding: .utf8) else { return nil }
    var lines = head.components(separatedBy: "\r\n")
    guard !lines.isEmpty else { return nil }
    let requestLine = lines.removeFirst().split(separator: " ", omittingEmptySubsequences: true)
    guard requestLine.count == 3, requestLine[2].hasPrefix("HTTP/1."),
          requestLine[1].hasPrefix("/") else { return nil }
    var headers: [String: String] = [:]
    for line in lines {
      guard let colon = line.firstIndex(of: ":") else { continue }
      let name = line[line.startIndex..<colon].trimmingCharacters(in: .whitespaces).lowercased()
      let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
      headers[name] = value
    }
    let length = Int(headers["content-length"] ?? "0") ?? 0
    let rest = buffer[headEnd.upperBound...]
    guard length >= 0, length <= 1024 * 1024, rest.count >= length else { return nil }
    let request = HTTPRequest(method: String(requestLine[0]), target: String(requestLine[1]), headers: headers)
    return (request, rest[rest.index(rest.startIndex, offsetBy: length)...])
  }
}

/// Lets the start completion fire once, whether the listener reports ready or failed first.
private final class Reported: @unchecked Sendable {
  private let lock = NSLock()
  private var done = false

  func once(_ body: () -> Void) {
    lock.lock()
    let first = !done
    done = true
    lock.unlock()
    if first { body() }
  }
}

private final class ConnectionBox: Hashable {
  let value: NWConnection

  init(_ value: NWConnection) {
    self.value = value
  }

  static func == (lhs: ConnectionBox, rhs: ConnectionBox) -> Bool {
    lhs.value === rhs.value
  }

  func hash(into hasher: inout Hasher) {
    hasher.combine(ObjectIdentifier(value))
  }
}

struct ServerError: Error, LocalizedError {
  let message: String

  init(_ message: String) {
    self.message = message
  }

  var errorDescription: String? { message }
}
