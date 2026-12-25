#if DEBUG
import Foundation
import WebKit

/// Folio trying itself out, for the build on GitHub. With FOLIO_TEST_FOLDER set (and _DEVICE, _COUNT, _FILES) it opens with
/// a library of its own, adds the files, syncs with the folder, says what it has and quits. (Not in a release build.)
@MainActor
enum SelfTest {
    private static let env = ProcessInfo.processInfo.environment
    static let folder = env["FOLIO_TEST_FOLDER"].map { URL(fileURLWithPath: $0, isDirectory: true) }
    static var store: WKWebsiteDataStore? {
        env["FOLIO_TEST_DEVICE"].flatMap { UUID(uuidString: $0) }.map { WKWebsiteDataStore(forIdentifier: $0) }
    }

    private static func say(_ text: String) {
        FileHandle.standardError.write(Data("SELFTEST \(text)\n".utf8))
    }

    /// Whatever the page complains about is said too.
    private final class Listener: NSObject, WKScriptMessageHandler {
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            SelfTest.say("page: \(message.body)")
        }
    }

    static func prepare(_ set: WKWebViewConfiguration) {
        guard folder != nil else { return }
        if let store { set.websiteDataStore = store }
        set.userContentController.add(Listener(), name: "said")
        let ear = """
        const said = (...a) => webkit.messageHandlers.said.postMessage(a.map((x) => (x && x.stack ? x + ' ' + x.stack : String(x))).join(' ').slice(0, 900));
        for (const k of ['error', 'warn']) { const was = console[k]; console[k] = (...a) => { said(k, ...a); was.apply(console, a); }; }
        window.addEventListener('error', (e) => said('error', e.message || e.target && (e.target.src || e.target.href), e.filename, e.lineno), true);
        window.addEventListener('unhandledrejection', (e) => said('rejected', e.reason));
        window.said = said;
        """
        set.userContentController.addUserScript(WKUserScript(source: ear, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    /// However it goes, it ends.
    static func watch() {
        say("started")
        Task {
            try? await Task.sleep(for: .seconds(240))
            say("BAD out of time")
            exit(1)
        }
    }

    static func run(_ web: WKWebView) {
        guard folder != nil else { return }
        say("window open")
        let books = (env["FOLIO_TEST_FILES"] ?? "").split(separator: ":").compactMap { path -> [String: String]? in
            let url = URL(fileURLWithPath: String(path))
            return (try? Data(contentsOf: url)).map { ["name": url.lastPathComponent, "data": $0.base64EncodedString()] }
        }
        Task {
            do {
                var ready = false
                for _ in 0 ..< 120 where !ready {
                    try await Task.sleep(for: .milliseconds(500))
                    ready = (try? await web.evaluateJavaScript("!!(window.folio && folio.sync && folio.sync.engine.clock)")) as? Bool == true
                }
                say(ready ? "page ready" : "page not ready")
                let said = try await web.callAsyncJavaScript(script, arguments: ["books": books, "wanted": Int(env["FOLIO_TEST_COUNT"] ?? "") ?? 0], contentWorld: .page)
                let text = said as? String ?? "BAD nothing"
                say(text)
                exit(text.hasPrefix("ok") ? 0 : 1)
            } catch {
                say("BAD \(error)")
                exit(1)
            }
        }
    }

    private static let script = """
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const step = (name, job, ms = 60000) => Promise.race([Promise.resolve(job).then((v) => (said('step', name, 'done'), v)), wait(ms).then(() => said('step', name, 'TOOK TOO LONG'))]);
    const files = books.map((b) => new File([Uint8Array.from(atob(b.data), (c) => c.charCodeAt(0))], b.name));
    for (const f of files) await step('add ' + f.name, folio.addFiles([f]));
    const store = await import('folio://app/js/store.js');
    const e = folio.sync.engine;
    const round = async () => { while (e.busy) await e.busy; await e.now(); while (e.busy) await e.busy; };
    const until = performance.now() + 40000;
    const short = () => e.error || folio.metas.length < wanted;
    do { await step('sync', round(), 20000); if (short()) await wait(500); } while (short() && performance.now() < until);
    // a stroke on the first page of the first book, once; the next device has to have it
    const first = folio.metas.slice().sort((a, b) => (a.title < b.title ? -1 : 1))[0];
    if (files.length && first) await store.putMarks(first.id, 1, [{ tool: 'pen', c: [20, 20, 20], a: 1, w: 0.002, tip: 'round', pts: [0.1, 0.3, 0.2, 0.31], wf: [1, 1] }]);
    await step('sync', round(), 20000);
    await step('sync', round(), 20000);
    const marks = first ? (await store.getMarks(first.id)).get(1) || [] : [];
    // and it opens, its pages drawn
    let pages = 0;
    if (first) {
      folio.openBookById(first.id);
      for (let i = 0; i < 60 && !pages; i++) { await wait(500); pages = [...(folio.reader.pages ? folio.reader.pages.values() : [])].filter((p) => p.tex).length; }
    }
    const good = !e.error && folio.metas.length === wanted && marks.length === 1 && pages > 0;
    return (good ? 'ok ' : 'BAD ') + JSON.stringify({ books: folio.metas.map((m) => m.title), marks: marks.length, pages, status: e.status(), error: e.error, gl: folio.renderer.capabilities.isWebGL2, secure: isSecureContext, visible: document.visibilityState });
    """
}
#endif
