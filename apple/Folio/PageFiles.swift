import Foundation
import UniformTypeIdentifiers
import WebKit

/// Gives the page its files: folio://app/… is the copy of Folio inside the app, folio://app/-/file?p=… a file of the
/// iCloud folder. Nothing comes from the network.
@MainActor
final class PageFiles: NSObject, WKURLSchemeHandler {
    nonisolated static let scheme = "folio"
    static let start = URL(string: "folio://app/index.html")!

    private let folder: SyncFolder
    private let web = Bundle.main.resourceURL!.appendingPathComponent("web", isDirectory: true).standardizedFileURL
    private let queue = DispatchQueue(label: "folio.page", qos: .userInitiated, attributes: .concurrent)
    private var running: [ObjectIdentifier: WKURLSchemeTask] = [:]

    init(folder: SyncFolder) {
        self.folder = folder
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        running[id] = task
        guard let url = task.request.url, url.host == "app" else { return fail(id) }
        if url.path == "/-/file" {
            let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "p" }?.value ?? ""
            let folder = folder
            folder.queue.async {
                do {
                    try folder.read(path, size: { size in
                        DispatchQueue.main.sync { MainActor.assumeIsolated { self.head(id, url, "application/octet-stream", size) } }
                    }, each: { data in
                        DispatchQueue.main.sync { MainActor.assumeIsolated { self.body(id, data) } }
                    })
                    DispatchQueue.main.async { self.finish(id) }
                } catch {
                    DispatchQueue.main.async { self.fail(id) }
                }
            }
            return
        }
        let file = web.appendingPathComponent(url.path == "/" ? "index.html" : url.path).standardizedFileURL
        guard file.path.hasPrefix(web.path + "/") else { return fail(id) }
        queue.async {
            let data = try? Data(contentsOf: file, options: .mappedIfSafe)
            DispatchQueue.main.async {
                guard let data else { return self.missing(id, url) }
                self.head(id, url, Self.mime(file.pathExtension), data.count)
                _ = self.body(id, data)
                self.finish(id)
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        running[ObjectIdentifier(task)] = nil
    }

    // (a task that was stopped must not be spoken to again: it is no longer in `running`)
    private func head(_ id: ObjectIdentifier, _ url: URL, _ type: String, _ size: Int, status: Int = 200) {
        let fields = ["Content-Type": type, "Content-Length": String(size), "Cache-Control": "no-store"]
        running[id]?.didReceive(HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: fields)!)
    }

    private func body(_ id: ObjectIdentifier, _ data: Data) -> Bool {
        guard let task = running[id] else { return false }
        task.didReceive(data)
        return true
    }

    private func finish(_ id: ObjectIdentifier) {
        running.removeValue(forKey: id)?.didFinish()
    }

    private func missing(_ id: ObjectIdentifier, _ url: URL) {
        head(id, url, "text/plain", 0, status: 404)
        finish(id)
    }

    private func fail(_ id: ObjectIdentifier) {
        running.removeValue(forKey: id)?.didFailWithError(URLError(.cannotOpenFile))
    }

    /// Modules are only run when they are said to be JavaScript.
    private static func mime(_ ext: String) -> String {
        switch ext.lowercased() {
        case "html": "text/html; charset=utf-8"
        case "js", "mjs": "text/javascript; charset=utf-8"
        case "css": "text/css; charset=utf-8"
        case "json", "webmanifest": "application/json"
        case "webp": "image/webp"
        case "woff2": "font/woff2"
        case "wasm": "application/wasm"
        case "txt": "text/plain; charset=utf-8"
        default: UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
        }
    }
}
