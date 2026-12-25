#if DEBUG
import Foundation
import WebKit

/// Folio trying itself out, for the build on GitHub: `Folio -selftest <folder> <device> <expected> [files…]` opens with a
/// library of its own, adds the files, syncs with the folder, says what it has and quits. (Not in a release build.)
@MainActor
enum SelfTest {
    private static let args: [String]? = {
        let all = ProcessInfo.processInfo.arguments
        guard let i = all.firstIndex(of: "-selftest"), all.count > i + 3 else { return nil }
        return Array(all[(i + 1)...])
    }()

    static var folder: URL? { args.map { URL(fileURLWithPath: $0[0], isDirectory: true) } }
    static var store: WKWebsiteDataStore? {
        args.flatMap { UUID(uuidString: $0[1]) }.map { WKWebsiteDataStore(forIdentifier: $0) }
    }

    static func run(_ web: WKWebView) {
        guard let args else { return }
        let books = args.dropFirst(3).compactMap { path -> [String: String]? in
            let url = URL(fileURLWithPath: path)
            return (try? Data(contentsOf: url)).map { ["name": url.lastPathComponent, "data": $0.base64EncodedString()] }
        }
        Task {
            do {
                for _ in 0 ..< 240 {
                    if (try? await web.evaluateJavaScript("!!(window.folio && folio.sync && folio.sync.engine.clock)")) as? Bool == true { break }
                    try await Task.sleep(for: .milliseconds(500))
                }
                let said = try await web.callAsyncJavaScript(script, arguments: ["books": books, "wanted": Int(args[2]) ?? 0], contentWorld: .page)
                print("SELFTEST", said as? String ?? "nothing")
                fflush(stdout)
                exit((said as? String)?.hasPrefix("ok") == true ? 0 : 1)
            } catch {
                print("SELFTEST failed", error)
                fflush(stdout)
                exit(1)
            }
        }
    }

    private static let script = """
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const files = books.map((b) => new File([Uint8Array.from(atob(b.data), (c) => c.charCodeAt(0))], b.name));
    if (files.length) await folio.addFiles(files);
    const store = await import('folio://app/js/store.js');
    const e = folio.sync.engine;
    const round = async () => { while (e.busy) await e.busy; await e.now(); while (e.busy) await e.busy; };
    const until = performance.now() + 60000;
    do { await round(); if (e.error || folio.metas.length < wanted) await wait(500); } while ((e.error || folio.metas.length < wanted) && performance.now() < until);
    // a stroke on the first page of the first book, once; the next device has to have it
    const first = folio.metas.slice().sort((a, b) => (a.title < b.title ? -1 : 1))[0];
    if (files.length && first) await store.putMarks(first.id, 1, [{ tool: 'pen', c: [20, 20, 20], a: 1, w: 0.002, tip: 'round', pts: [0.1, 0.3, 0.2, 0.31], wf: [1, 1] }]);
    await round(); await round();
    const marks = first ? (await store.getMarks(first.id)).get(1) || [] : [];
    // and it opens, its pages drawn
    let pages = 0;
    if (first) {
      folio.openBookById(first.id);
      for (let i = 0; i < 120 && !pages; i++) { await wait(500); pages = [...folio.reader.pages.values()].filter((p) => p.tex).length; }
    }
    const good = !e.error && folio.metas.length === wanted && marks.length === 1 && pages > 0;
    return (good ? 'ok ' : 'BAD ') + JSON.stringify({ books: folio.metas.map((m) => m.title), marks: marks.length, pages, status: e.status(), error: e.error, gl: folio.renderer.capabilities.isWebGL2, secure: isSecureContext });
    """
}
#endif
