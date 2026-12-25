import Combine
import Foundation
import WebKit
#if os(iOS)
import UIKit
#endif

/// What the page asks of the app (js/sync/host.js), and the folder behind it.
@MainActor
final class FolioModel: NSObject, ObservableObject, WKScriptMessageHandlerWithReply {
    static let shared = FolioModel()

    @Published var choosing = false
    let folder = SyncFolder()
    weak var web: WKWebView?

    private var waiting: CheckedContinuation<URL?, Never>?
    private var told: Task<Void, Never>?

    override init() {
        super.init()
        folder.onChange = { Task { @MainActor in FolioModel.shared.changed() } }
        #if DEBUG
        if let test = SelfTest.folder {
            SelfTest.watch()
            try? folder.use(test, remember: false)
            return
        }
        #endif
        folder.restore()
    }

    // MARK: Messages

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        // (only the app's own page: it holds nothing else)
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == PageFiles.scheme,
              let ask = message.body as? [String: Any], let op = ask["op"] as? String
        else { return (nil, "Not understood") }
        do {
            return (try await answer(op, ask), nil)
        } catch {
            return (nil, error.localizedDescription)
        }
    }

    private func answer(_ op: String, _ ask: [String: Any]) async throws -> Any? {
        let path = ask["path"] as? String ?? ""
        let id = ask["id"] as? String ?? ""
        let folder = folder
        switch op {
        case "folder":
            return folder.about
        case "choose":
            guard let url = await choose() else { return nil }
            try folder.use(url)
            return folder.about
        case "forget":
            folder.forget()
            return nil
        case "list":
            // (as JSON: a dictionary of Anys can't go from one thread to another)
            let json = try await work { try JSONSerialization.data(withJSONObject: folder.list()) }
            return try JSONSerialization.jsonObject(with: json)
        case "bring":
            try await work { try folder.bring(path) }
        case "remove":
            try await work { try folder.remove(path) }
        case "begin":
            return try await work { try folder.begin(path) }
        case "piece":
            let text = ask["data"] as? String ?? ""
            try await work {
                guard let data = Data(base64Encoded: text) else { throw SyncFolder.Problem("Damaged on the way") }
                try folder.piece(id, data)
            }
        case "finish":
            try await work { try folder.finish(id) }
        case "drop":
            try await work { folder.drop(id) }
        default:
            throw SyncFolder.Problem("Not understood")
        }
        return nil
    }

    private func work<T: Sendable>(_ job: @escaping @Sendable () throws -> T) async throws -> T {
        let queue = folder.queue
        return try await withCheckedThrowingContinuation { done in
            queue.async { done.resume(with: Result { try job() }) }
        }
    }

    // MARK: Choosing the folder

    private func choose() async -> URL? {
        guard waiting == nil else { return nil }
        return await withCheckedContinuation {
            waiting = $0
            choosing = true
        }
    }

    func chosen(_ url: URL?) {
        waiting?.resume(returning: url)
        waiting = nil
    }

    // MARK: Changes

    /// Told once things have settled: iCloud brings many files at a time.
    private func changed() {
        told?.cancel()
        told = Task {
            try? await Task.sleep(for: .milliseconds(700))
            guard !Task.isCancelled else { return }
            _ = try? await web?.evaluateJavaScript("window.dispatchEvent(new Event('folio-folder')); 0")
        }
    }

    #if os(iOS)
    func finishInBackground() {
        var task = UIBackgroundTaskIdentifier.invalid
        let end = {
            guard task != .invalid else { return }
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
        task = UIApplication.shared.beginBackgroundTask(expirationHandler: end)
        Task {
            try? await Task.sleep(for: .seconds(15))
            end()
        }
    }
    #endif
}
