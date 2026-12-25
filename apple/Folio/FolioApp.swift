import SwiftUI
import UniformTypeIdentifiers

@main
struct FolioApp: App {
    @StateObject private var model = FolioModel.shared
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        #if os(macOS)
        Window("Folio", id: "main") {
            FolioScreen(model: model).frame(minWidth: 640, minHeight: 480)
        }
        .defaultSize(width: 1280, height: 860)
        #else
        WindowGroup {
            FolioScreen(model: model)
        }
        .onChange(of: phase) { _, now in
            // the last strokes are still being written to the folder
            if now == .background { model.finishInBackground() }
        }
        #endif
    }
}

struct FolioScreen: View {
    @ObservedObject var model: FolioModel

    var body: some View {
        FolioWeb(model: model)
            #if os(iOS)
            .ignoresSafeArea()
            #endif
            .fileImporter(
                isPresented: $model.choosing,
                allowedContentTypes: [.folder],
                allowsMultipleSelection: false,
                onCompletion: { model.chosen(try? $0.get().first) },
                onCancellation: { model.chosen(nil) }
            )
    }
}
