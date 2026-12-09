import SwiftUI
import AppIntents
import WidgetKit

struct StatusEntry: TimelineEntry {
    let date: Date
    let summary: WidgetSummary?
    /// Short reason shown when the summary is stale or missing ("Not set up", "Token rejected", …).
    let note: String?
}

struct StatusProvider: TimelineProvider {
    func placeholder(in context: Context) -> StatusEntry { StatusEntry(date: .now, summary: .sample, note: nil) }

    func getSnapshot(in context: Context, completion: @escaping (StatusEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : StatusEntry(date: .now, summary: SnapshotCache.load() ?? .sample, note: nil))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<StatusEntry>) -> Void) {
        Task {
            let next = Date().addingTimeInterval(15 * 60) // iOS budgets refreshes; real cadence is ~15–60 min.
            var entry: StatusEntry
            if let credentials = SecretStore.load() {
                do {
                    let summary = try await SummaryClient.fetch(credentials)
                    SnapshotCache.save(summary)
                    entry = StatusEntry(date: .now, summary: summary, note: nil)
                } catch {
                    entry = StatusEntry(date: .now, summary: SnapshotCache.load(), note: error.localizedDescription)
                }
            } else {
                entry = StatusEntry(date: .now, summary: nil, note: SummaryError.notConfigured.localizedDescription)
            }
            completion(Timeline(entries: [entry], policy: .after(next)))
        }
    }
}

struct StatusWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "PCCStatus", provider: StatusProvider()) { entry in
            StatusWidgetView(entry: entry)
        }
        .configurationDisplayName("PCC Status")
        .description("Backend uptime and deploy health at a glance.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular])
    }
}

@main
struct PCCWidgetBundle: WidgetBundle {
    var body: some Widget { StatusWidget() }
}

struct StatusWidgetView: View {
    let entry: StatusEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    private var pal: HUDPalette { HUDPalette.forScheme(scheme) }
    private var url: URL? { URL(string: entry.summary?.appUrl ?? AppGroup.defaultURL) }

    var body: some View {
        Group {
            if let s = entry.summary {
                content(s)
            } else {
                VStack(spacing: 4) {
                    Text("PCC").font(.system(.headline, design: .monospaced)).foregroundStyle(pal.accent)
                    Text((entry.note ?? "No data").uppercased()).font(.system(size: 10, design: .monospaced)).foregroundStyle(pal.dim)
                }
            }
        }
        .widgetURL(url)
        .containerBackground(for: .widget) {
            if family == .accessoryCircular || family == .accessoryRectangular { Color.clear } else { HUDBackground(palette: pal) }
        }
    }

    @ViewBuilder private func content(_ s: WidgetSummary) -> some View {
        switch family {
        case .accessoryCircular:
            CoreGauge(up: s.totals.up, total: s.totals.projects, overall: s.overall, showLabel: false)
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Text("PCC · \(s.overall.rawValue.uppercased())").font(.system(size: 11, weight: .bold, design: .monospaced))
                Text("\(s.totals.up)/\(s.totals.projects) UP · \(s.totals.down) DOWN").font(.system(size: 10, design: .monospaced))
                if let worst = s.projects.first, worst.health != .up {
                    Text("\(worst.name) \(worst.telemetry)").font(.system(size: 10, design: .monospaced)).lineLimit(1)
                }
            }
        case .systemSmall:
            VStack(spacing: 4) {
                CoreGauge(up: s.totals.up, total: s.totals.projects, overall: s.overall)
                footer(s)
            }
        case .systemMedium:
            HStack(spacing: 10) {
                VStack(spacing: 4) {
                    CoreGauge(up: s.totals.up, total: s.totals.projects, overall: s.overall).frame(width: 96)
                    wakeButton
                }
                rows(s, count: 3)
            }
        default: // large
            VStack(spacing: 8) {
                CoreGauge(up: s.totals.up, total: s.totals.projects, overall: s.overall).frame(height: 130)
                rows(s, count: 5)
                HStack { wakeButton; footer(s) }
            }
        }
    }

    private func rows(_ s: WidgetSummary, count: Int) -> some View {
        VStack(spacing: 5) {
            ForEach(s.projects.prefix(count)) { project in
                Link(destination: URL(string: s.appUrl + (project.type == "backend" ? "/backend" : "/frontend")) ?? url ?? URL(string: "https://example.com")!) {
                    ProjectRow(project: project)
                }
            }
            if s.projects.isEmpty { Text("NO PROJECTS").font(.system(size: 10, design: .monospaced)).foregroundStyle(pal.dim) }
        }
    }

    private var wakeButton: some View {
        Button(intent: WakeAllIntent()) {
            Text("⚡ WAKE ALL").font(.system(size: 9, weight: .bold, design: .monospaced)).foregroundStyle(pal.accent)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .overlay(CornerBrackets(length: 5).stroke(pal.accent.opacity(0.85), lineWidth: 1.1))
        }
        .buttonStyle(.plain)
    }

    private func footer(_ s: WidgetSummary) -> some View {
        Text(entry.note.map { "STALE · \($0.uppercased())" } ?? "SYS \(s.overall.rawValue.uppercased())")
            .font(.system(size: 8, design: .monospaced)).tracking(1).foregroundStyle(entry.note == nil ? pal.dim : pal.color(.warn))
            .lineLimit(1)
    }
}
