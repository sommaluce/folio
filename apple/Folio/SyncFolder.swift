import Foundation

/// The folder in iCloud Drive that all your devices share. It is one you choose, so the app needs no iCloud rights of its
/// own and can be signed with a free Apple ID. All work on files happens on `queue`, coordinated with iCloud.
final class SyncFolder: NSObject, NSFilePresenter, @unchecked Sendable {
    struct Problem: LocalizedError {
        let errorDescription: String?
        init(_ text: String) { errorDescription = text }
    }

    static let name = "Folio"
    private static let key = "folder"

    let queue = DispatchQueue(label: "folio.folder", qos: .userInitiated)
    var onChange: (@Sendable () -> Void)?

    private let lock = NSLock()
    private var chosen: URL? // what was picked: the right to it is held as long as it is in use
    private var _root: URL?
    private var uploads: [String: (path: String, file: URL)] = [:] // (only on queue)

    var root: URL? {
        lock.lock()
        defer { lock.unlock() }
        return _root
    }

    // MARK: Choosing

    /// The folder of last time.
    func restore() {
        guard let data = UserDefaults.standard.data(forKey: Self.key) else { return }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: data, options: [], relativeTo: nil, bookmarkDataIsStale: &stale) else { return }
        try? use(url, remember: stale)
    }

    func use(_ url: URL, remember: Bool = true) throws {
        forget(remembered: false)
        let held = url.startAccessingSecurityScopedResource()
        do {
            // iCloud Drive itself may be picked, or the Folio folder in it: it is the same one either way
            var at = url
            if url.lastPathComponent != Self.name, !Self.isLibrary(url) {
                at = url.appendingPathComponent(Self.name, isDirectory: true)
            }
            try FileManager.default.createDirectory(at: at, withIntermediateDirectories: true)
            if remember { UserDefaults.standard.set(try url.bookmarkData(), forKey: Self.key) }
            lock.lock()
            chosen = held ? url : nil
            _root = at.resolvingSymlinksInPath()
            lock.unlock()
            NSFileCoordinator.addFilePresenter(self)
        } catch {
            if held { url.stopAccessingSecurityScopedResource() }
            throw error
        }
    }

    func forget(remembered: Bool = true) {
        if root != nil { NSFileCoordinator.removeFilePresenter(self) }
        lock.lock()
        chosen?.stopAccessingSecurityScopedResource()
        chosen = nil
        _root = nil
        lock.unlock()
        if remembered { UserDefaults.standard.removeObject(forKey: Self.key) }
    }

    private static func isLibrary(_ url: URL) -> Bool {
        ["state", "books"].allSatisfy { FileManager.default.fileExists(atPath: url.appendingPathComponent($0).path) }
    }

    /// What the page is told about it.
    var about: [String: Any]? {
        guard let root else { return nil }
        return ["name": root.lastPathComponent, "id": root.path, "icloud": FileManager.default.isUbiquitousItem(at: root)]
    }

    // MARK: Files

    /// A file in the folder, and never one outside it.
    private func url(_ path: String) throws -> URL {
        guard let root else { throw Problem("No folder has been chosen") }
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard !parts.isEmpty, parts.count < 6, parts.allSatisfy({ part in
            !part.isEmpty && !part.hasPrefix(".") && part.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "._-".contains($0)) }
        }) else { throw Problem("Not a file of the library") }
        return parts.reduce(root) { $0.appendingPathComponent(String($1)) }
    }

    /// Everything in it. What iCloud has not brought yet is listed too, as not here.
    func list() throws -> [[String: Any]] {
        guard let root else { throw Problem("No folder has been chosen") }
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .fileSizeKey, .contentModificationDateKey, .isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey]
        var out: [[String: Any]] = []
        for top in ["books", "state"] {
            let dir = root.appendingPathComponent(top, isDirectory: true)
            guard FileManager.default.fileExists(atPath: dir.path) else { continue }
            var failed: Error?
            guard let all = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: Array(keys), options: [], errorHandler: { failed = $1; return false }) else {
                throw Problem("The folder can't be read")
            }
            let start = dir.resolvingSymlinksInPath().pathComponents.count
            for case let file as URL in all {
                let v = try file.resourceValues(forKeys: keys)
                guard v.isRegularFile == true else { continue }
                var parts = Array(file.resolvingSymlinksInPath().pathComponents.dropFirst(start))
                guard var last = parts.popLast() else { continue }
                var here = v.isUbiquitousItem != true || v.ubiquitousItemDownloadingStatus != .notDownloaded
                // (older systems leave ".name.icloud" where a file is still to come)
                if last.hasPrefix("."), last.hasSuffix(".icloud") {
                    last = String(last.dropFirst().dropLast(7))
                    here = false
                }
                if last.hasPrefix(".") { continue }
                out.append([
                    "p": ([top] + parts + [last]).joined(separator: "/"),
                    "s": v.fileSize ?? 0,
                    "m": (v.contentModificationDate?.timeIntervalSince1970 ?? 0) * 1000,
                    "here": here,
                ])
            }
            if let failed { throw failed }
        }
        return out
    }

    func bring(_ path: String) throws {
        let file = try url(path)
        if FileManager.default.isUbiquitousItem(at: file) || !FileManager.default.fileExists(atPath: file.path) {
            try FileManager.default.startDownloadingUbiquitousItem(at: file)
        }
    }

    /// Piece by piece, so that a large book is never in memory as a whole. `each` returns false to stop.
    func read(_ path: String, size: (Int) -> Void, each: (Data) -> Bool) throws {
        let file = try url(path)
        try coordinate(reading: file) { at in
            let handle = try FileHandle(forReadingFrom: at)
            defer { try? handle.close() }
            let length = try handle.seekToEnd()
            try handle.seek(toOffset: 0)
            size(Int(length))
            while let data = try handle.read(upToCount: 2 << 20), !data.isEmpty {
                if !each(data) { return }
            }
        }
    }

    func begin(_ path: String) throws -> String {
        _ = try url(path)
        let id = UUID().uuidString
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("folio-" + id)
        guard FileManager.default.createFile(atPath: file.path, contents: nil) else { throw Problem("There is no room to write") }
        uploads[id] = (path, file)
        return id
    }

    func piece(_ id: String, _ data: Data) throws {
        guard let up = uploads[id] else { throw Problem("Nothing is being written") }
        let handle = try FileHandle(forWritingTo: up.file)
        defer { try? handle.close() }
        try handle.seekToEnd()
        try handle.write(contentsOf: data)
    }

    func finish(_ id: String) throws {
        guard let up = uploads.removeValue(forKey: id) else { throw Problem("Nothing is being written") }
        defer { try? FileManager.default.removeItem(at: up.file) }
        let file = try url(up.path)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try coordinate(writing: file, .forReplacing) { at in
            // (whole or not at all)
            if FileManager.default.fileExists(atPath: at.path) {
                _ = try FileManager.default.replaceItemAt(at, withItemAt: up.file)
            } else {
                try FileManager.default.moveItem(at: up.file, to: at)
            }
        }
    }

    func drop(_ id: String) {
        if let up = uploads.removeValue(forKey: id) { try? FileManager.default.removeItem(at: up.file) }
    }

    func remove(_ path: String) throws {
        let file = try url(path)
        try coordinate(writing: file, .forDeleting) { at in
            do {
                try FileManager.default.removeItem(at: at)
            } catch CocoaError.fileNoSuchFile {}
        }
        // the book's own folder goes with its last file
        let dir = file.deletingLastPathComponent()
        if let rest = try? FileManager.default.contentsOfDirectory(atPath: dir.path), rest.isEmpty {
            try? FileManager.default.removeItem(at: dir)
        }
    }

    private func coordinate(reading file: URL, _ work: (URL) throws -> Void) throws {
        var problem: NSError?
        var inner: Error?
        NSFileCoordinator(filePresenter: self).coordinate(readingItemAt: file, options: .withoutChanges, error: &problem) { at in
            do { try work(at) } catch { inner = error }
        }
        if let failed = inner ?? problem { throw failed }
    }

    private func coordinate(writing file: URL, _ how: NSFileCoordinator.WritingOptions, _ work: (URL) throws -> Void) throws {
        var problem: NSError?
        var inner: Error?
        NSFileCoordinator(filePresenter: self).coordinate(writingItemAt: file, options: how, error: &problem) { at in
            do { try work(at) } catch { inner = error }
        }
        if let failed = inner ?? problem { throw failed }
    }

    // MARK: NSFilePresenter — iCloud brought something

    var presentedItemURL: URL? { root }
    let presentedItemOperationQueue: OperationQueue = {
        let q = OperationQueue()
        q.maxConcurrentOperationCount = 1
        return q
    }()

    func presentedItemDidChange() { onChange?() }
    func presentedSubitemDidAppear(at url: URL) { onChange?() }
    func presentedSubitemDidChange(at url: URL) { onChange?() }
}
