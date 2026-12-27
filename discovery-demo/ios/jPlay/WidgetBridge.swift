import AppIntents
import Foundation
import WidgetKit

// The extension sees a display snapshot only. The app retains the session and plays the audio.
struct Dashboard: Codable, Equatable {
    static let kind = "jPlayDashboard"
    static let group = "group.com.nowplaying.discovery.jplay"
    static let empty = Dashboard(title: "jPlay", artist: "Open jPlay to load your queue")
    let title: String
    let artist: String
    var next = ""
    var playing = false
    var canGoBack = false
    var canGoForward = false
    var selection = ""

    static func read() -> Dashboard {
        guard let data = UserDefaults(suiteName: group)?.data(forKey: kind),
              let result = try? JSONDecoder().decode(Self.self, from: data) else { return .empty }
        return result
    }

    #if !JPLAY_WIDGET
    func save() {
        guard self != Self.read(), let store = UserDefaults(suiteName: Self.group) else { return }
        if self == .empty { store.removeObject(forKey: Self.kind) }
        else { store.set(try? JSONEncoder().encode(self), forKey: Self.kind) }
        WidgetCenter.shared.reloadTimelines(ofKind: Self.kind)
    }
    #endif
}

@available(iOS 17, *)
struct TransportIntent: AudioPlaybackIntent {
    static var title: LocalizedStringResource = "Control jPlay"
    static var isDiscoverable: Bool { false }
    @Parameter(title: "Command") var command: String
    @Parameter(title: "Selection") var selection: String

    init() {}
    init(_ command: String, _ selection: String) {
        self.command = command
        self.selection = selection
    }

    @MainActor func perform() async throws -> some IntentResult {
        #if !JPLAY_WIDGET
        await QueuePlayer.shared.handleWidget(command, selection: selection)
        #endif
        return .result()
    }
}
