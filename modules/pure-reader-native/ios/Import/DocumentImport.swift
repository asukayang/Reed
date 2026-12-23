import UIKit
import UniformTypeIdentifiers

struct ImportFailure {
  let source: String
  let message: String
}

struct ImportReport {
  var copied: [URL] = []
  var failed: [ImportFailure] = []
}

/// System "Files" picker. The picker and its delegate live on the main thread; the copies
/// run on a utility queue.
final class DocumentPickerController: NSObject, UIDocumentPickerDelegate {
  private static var current: DocumentPickerController?

  private var completion: ((Result<[URL], Error>) -> Void)?

  /// Books the user may pick. CBZ has no system type, so it is matched by extension.
  static var bookTypes: [UTType] {
    [UTType.epub, .pdf, .plainText, .zip, UTType(filenameExtension: "cbz")].compactMap { $0 }
  }

  /// Shows the picker. Cancel resolves with an empty list; only a picker that cannot be
  /// presented rejects.
  static func show(directory: Bool, completion: @escaping (Result<[URL], Error>) -> Void) {
    let controller = DocumentPickerController()
    controller.completion = completion
    current = controller
    controller.present(directory: directory)
  }

  private func present(directory: Bool) {
    guard let presenter = Self.topViewController() else {
      finish(.failure(ReaderCoreError.core("无法打开系统文件选择器")))
      return
    }
    let picker = UIDocumentPickerViewController(
      forOpeningContentTypes: directory ? [.folder] : Self.bookTypes,
      asCopy: false
    )
    picker.allowsMultipleSelection = true
    picker.delegate = self
    presenter.present(picker, animated: true)
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    finish(.success(urls))
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    finish(.success([]))
  }

  private func finish(_ result: Result<[URL], Error>) {
    guard let completion else { return }
    self.completion = nil
    Self.current = nil
    completion(result)
  }

  private static func topViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let windows = scenes.flatMap { $0.windows }.filter { $0.isKeyWindow } + scenes.flatMap { $0.windows }
    var top = windows.first?.rootViewController
    while let presented = top?.presentedViewController { top = presented }
    return top
  }
}

enum DocumentImport {
  /// Copies what the user picked into app-owned storage, keeping a folder's relative layout.
  /// Each item succeeds or fails on its own; a failed item leaves no partial copy behind.
  static func copy(_ urls: [URL], into inbox: URL, completion: @escaping (ImportReport) -> Void) {
    DispatchQueue.global(qos: .userInitiated).async {
      var report = ImportReport()
      for source in urls {
        do {
          report.copied.append(try copyOne(source, into: inbox))
        } catch {
          report.failed.append(ImportFailure(source: source.path, message: (error as NSError).localizedDescription))
        }
      }
      completion(report)
    }
  }

  private static func copyOne(_ source: URL, into inbox: URL) throws -> URL {
    let scoped = source.startAccessingSecurityScopedResource()
    defer { if scoped { source.stopAccessingSecurityScopedResource() } }
    let name = source.lastPathComponent.isEmpty ? UUID().uuidString : source.lastPathComponent
    let folder = inbox.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var destination = folder.appendingPathComponent(name)
    do {
      // Items from iCloud Drive or other providers may not be on the device yet. The
      // coordinator fetches them (a whole folder included) and hands over a readable URL.
      let coordinator = NSFileCoordinator(filePresenter: nil)
      var coordinationError: NSError?
      var copyError: Error?
      coordinator.coordinate(readingItemAt: source, options: [], error: &coordinationError) { readURL in
        do {
          let isDirectory = try readURL.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true
          destination = folder.appendingPathComponent(name, isDirectory: isDirectory)
          try FileManager.default.copyItem(at: readURL, to: destination)
        } catch {
          copyError = error
        }
      }
      if let error = coordinationError { throw error }
      if let error = copyError { throw error }
    } catch {
      try? FileManager.default.removeItem(at: folder)
      throw error
    }
    return destination
  }
}
