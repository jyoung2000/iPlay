import SwiftUI
import WidgetKit

struct QueueEntry: TimelineEntry {
    let date = Date()
    let state: Dashboard
}

struct QueueTimeline: TimelineProvider {
    func placeholder(in context: Context) -> QueueEntry {
        QueueEntry(state: Dashboard(title: "Night drive", artist: "jPlay", next: "Up next", playing: true,
                                    canGoBack: true, canGoForward: true, selection: "preview"))
    }

    func getSnapshot(in context: Context, completion: @escaping (QueueEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : QueueEntry(state: .read()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<QueueEntry>) -> Void) {
        completion(Timeline(entries: [QueueEntry(state: .read())], policy: .never))
    }
}

struct DashboardView: View {
    @Environment(\.widgetFamily) private var family
    let state: Dashboard

    private func control(_ command: String, _ glyph: String, _ label: String, enabled: Bool = true) -> some View {
        let primary = command == "toggle"
        let height: CGFloat = family == .accessoryRectangular ? 28 : (family == .systemLarge ? 56 : 40)
        return Button(intent: TransportIntent(command, state.selection)) {
            Image(systemName: glyph)
                .font(.system(size: height * 0.45, weight: .bold))
                .frame(maxWidth: .infinity, minHeight: height)
                .background(.white.opacity(primary ? 0.24 : 0.08), in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(label))
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.35)
    }

    var body: some View {
        let accessory = family == .accessoryRectangular
        let large = family == .systemLarge
        VStack(alignment: .leading, spacing: accessory ? 2 : 6) {
            if !accessory {
                Label(state.playing ? "jPlay   •   Now playing" : "jPlay", systemImage: "waveform")
                    .font(.caption2.bold()).foregroundStyle(.mint).lineLimit(1)
                Spacer(minLength: 0)
            }
            Text(state.title).font(large ? .title.bold() : .headline)
                .lineLimit(large ? 2 : 1).minimumScaleFactor(0.8).privacySensitive()
            if !accessory || state.selection.isEmpty {
                Text(state.artist).font(large ? .title3 : .caption).opacity(0.8).lineLimit(1).privacySensitive()
            }
            if !state.selection.isEmpty {
                Spacer(minLength: 0)
                HStack(spacing: 4) {
                    control("previous", "backward.fill", "Previous", enabled: state.canGoBack)
                    control("toggle", state.playing ? "pause.fill" : "play.fill", state.playing ? "Pause" : "Play")
                    control("next", "forward.fill", "Next", enabled: state.canGoForward)
                }
                if large && !state.next.isEmpty {
                    Divider().overlay(.white.opacity(0.25)).padding(.vertical, 8)
                    Text("UP NEXT").font(.caption.bold()).foregroundStyle(.mint)
                    Text(state.next).font(.headline).lineLimit(1).privacySensitive()
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(accessory ? Color.primary : .white)
        .containerBackground(for: .widget) {
            LinearGradient(colors: [Color(red: 0.05, green: 0.22, blue: 0.27),
                                    Color(red: 0.03, green: 0.06, blue: 0.12)],
                           startPoint: .topLeading, endPoint: .bottomTrailing)
        }
    }
}

@main struct JPlayDashboard: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Dashboard.kind, provider: QueueTimeline()) { entry in
            DashboardView(state: entry.state)
        }
        .configurationDisplayName("jPlay")
        .description("Control the ready queue on your iPhone or iPad.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}
