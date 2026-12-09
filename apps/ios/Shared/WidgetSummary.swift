import Foundation

// Hand-mirrored from packages/types/src/widget.ts — keep in sync (bump `version` on breaking changes).
// Sample payload: packages/types/fixtures/widget-summary.json

enum BackendState: String, Codable { case up, down, sleeping, unknown }
enum DeployState: String, Codable { case ready, building, error, canceled, unknown }
enum Overall: String, Codable { case ok, degraded, down }

struct WidgetProject: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    let type: String            // "frontend" | "backend"
    let backend: BackendState?
    let responseMs: Int?
    let deploy: DeployState?
    let updatedAt: String?
}

struct WidgetTotals: Codable, Hashable {
    let projects: Int
    let up: Int
    let down: Int
    let sleeping: Int
    let unknown: Int
}

struct WidgetSummary: Codable, Hashable {
    static let supportedVersion = 1

    let version: Int
    let generatedAt: String
    let overall: Overall
    let totals: WidgetTotals
    let projects: [WidgetProject]
    let appUrl: String
}

/// Display bucket shared by every view so colours/labels stay consistent.
enum Health { case up, warn, down, unknown }

extension WidgetProject {
    var health: Health {
        if let backend {
            switch backend {
            case .up: return .up
            case .sleeping: return .warn
            case .down: return .down
            case .unknown: return .unknown
            }
        }
        switch deploy {
        case .ready: return .up
        case .building: return .warn
        case .error, .canceled: return .down
        default: return .unknown
        }
    }

    /// Monospace telemetry text, e.g. "LAT 142ms" or "DEPLOY READY".
    var telemetry: String {
        if let backend {
            switch backend {
            case .up: return responseMs.map { "LAT \($0)ms" } ?? "ONLINE"
            case .sleeping: return "SLEEPING"
            case .down: return "OFFLINE"
            case .unknown: return "NO SIGNAL"
            }
        }
        return "DEPLOY \((deploy ?? .unknown).rawValue.uppercased())"
    }
}

extension WidgetSummary {
    static let sample: WidgetSummary = WidgetSummary(
        version: 1,
        generatedAt: "2026-12-10T09:30:00.000Z",
        overall: .degraded,
        totals: WidgetTotals(projects: 4, up: 2, down: 0, sleeping: 1, unknown: 1),
        projects: [
            WidgetProject(id: "p_api", name: "core-api", type: "backend", backend: .sleeping, responseMs: nil, deploy: nil, updatedAt: "2026-12-10T09:20:00.000Z"),
            WidgetProject(id: "p_web", name: "marketing-site", type: "frontend", backend: nil, responseMs: nil, deploy: .ready, updatedAt: "2026-12-10T09:20:00.000Z"),
            WidgetProject(id: "p_auth", name: "auth-service", type: "backend", backend: .up, responseMs: 142, deploy: nil, updatedAt: "2026-12-10T09:20:00.000Z"),
            WidgetProject(id: "p_docs", name: "docs", type: "frontend", backend: nil, responseMs: nil, deploy: .unknown, updatedAt: nil),
        ],
        appUrl: "https://pcclongcelot.vercel.app"
    )
}
