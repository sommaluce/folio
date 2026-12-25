import SwiftUI
import WebKit
#if os(macOS)
import AppKit
typealias PlatformView = NSViewRepresentable
#else
import UIKit
typealias PlatformView = UIViewRepresentable
#endif

/// The page Folio is.
struct FolioWeb: PlatformView {
    let model: FolioModel

    func makeCoordinator() -> Keeper { Keeper() }

    private func make(_ keeper: Keeper) -> WKWebView {
        let set = WKWebViewConfiguration()
        set.setURLSchemeHandler(PageFiles(folder: model.folder), forURLScheme: PageFiles.scheme)
        set.userContentController.addScriptMessageHandler(model, contentWorld: .page, name: "folio")
        #if DEBUG
        if let store = SelfTest.store { set.websiteDataStore = store }
        #endif
        #if os(iOS)
        set.allowsInlineMediaPlayback = true
        #endif
        let web = WKWebView(frame: .zero, configuration: set)
        web.navigationDelegate = keeper
        web.uiDelegate = keeper
        web.allowsBackForwardNavigationGestures = false
        #if DEBUG
        web.isInspectable = true
        #endif
        #if os(iOS)
        // the page lays itself out around the notch, and has scrolling of its own
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.allowsLinkPreview = false
        #endif
        model.web = web
        web.load(URLRequest(url: PageFiles.start))
        #if DEBUG
        SelfTest.run(web)
        #endif
        return web
    }

    #if os(macOS)
    func makeNSView(context: Context) -> WKWebView { make(context.coordinator) }
    func updateNSView(_ view: WKWebView, context: Context) {}
    #else
    func makeUIView(context: Context) -> WKWebView { make(context.coordinator) }
    func updateUIView(_ view: WKWebView, context: Context) {}
    #endif
}

/// Files going in and out, and the page kept to itself.
@MainActor
final class Keeper: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private var saved: [ObjectIdentifier: URL] = [:]

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if action.shouldPerformDownload || url.scheme == "blob" { return .download }
        if url.scheme == PageFiles.scheme || url.scheme == "about" { return .allow }
        if action.navigationType == .linkActivated, ["http", "https", "mailto"].contains(url.scheme) {
            #if os(macOS)
            NSWorkspace.shared.open(url)
            #else
            await UIApplication.shared.open(url)
            #endif
        }
        return .cancel
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    /// The system took the page's memory (an iPad in the background): everything is saved, so it just starts again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.load(URLRequest(url: PageFiles.start))
    }

    // MARK: Exported books and backups

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename name: String) async -> URL? {
        #if os(macOS)
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        // (asked already whether to replace it; a download only goes where there is nothing)
        try? FileManager.default.removeItem(at: url)
        return url
        #else
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent(name)
        saved[ObjectIdentifier(download)] = url
        return url
        #endif
    }

    func downloadDidFinish(_ download: WKDownload) {
        #if os(iOS)
        guard let url = saved.removeValue(forKey: ObjectIdentifier(download)),
              let view = download.webView, let top = view.window?.rootViewController else { return }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        sheet.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        (top.presentedViewController ?? top).present(sheet, animated: true)
        #endif
    }

    // MARK: Choosing files (iOS does this by itself)

    #if os(macOS)
    func webView(_ webView: WKWebView, runOpenPanelWith asked: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo) async -> [URL]? {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = asked.allowsMultipleSelection
        panel.canChooseDirectories = asked.allowsDirectories
        panel.canChooseFiles = !asked.allowsDirectories
        return panel.runModal() == .OK ? panel.urls : nil
    }
    #endif
}
