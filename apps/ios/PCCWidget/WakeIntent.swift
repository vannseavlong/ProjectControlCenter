import AppIntents
import WidgetKit

/// Interactive-widget action (iOS 17): wakes all Render backends, then refreshes the widget.
struct WakeAllIntent: AppIntent {
    static var title: LocalizedStringResource = "Wake all backends"
    static var description = IntentDescription("Wakes every sleeping Render backend.")

    func perform() async throws -> some IntentResult {
        if let credentials = SecretStore.load() {
            _ = try? await SummaryClient.wakeAll(credentials)
            if let summary = try? await SummaryClient.fetch(credentials) { SnapshotCache.save(summary) }
        }
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}
