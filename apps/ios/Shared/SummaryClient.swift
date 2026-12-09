import Foundation

enum SummaryError: LocalizedError {
    case notConfigured, unauthorized, unsupportedVersion, http(Int), badURL

    var errorDescription: String? {
        switch self {
        case .notConfigured: return "Not set up"
        case .unauthorized: return "Token rejected"
        case .unsupportedVersion: return "Update app"
        case .http(let code): return "HTTP \(code)"
        case .badURL: return "Bad URL"
        }
    }
}

enum SummaryClient {
    /// `GET {base}/api/widget/summary` with the widget bearer token.
    static func fetch(_ credentials: Credentials, limit: Int = 12) async throws -> WidgetSummary {
        guard var components = URLComponents(string: credentials.baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))) else {
            throw SummaryError.badURL
        }
        components.path = "/api/widget/summary"
        components.queryItems = [URLQueryItem(name: "limit", value: String(limit))]
        guard let url = components.url else { throw SummaryError.badURL }

        var request = URLRequest(url: url, timeoutInterval: 20)
        request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw SummaryError.unauthorized }
        guard status == 200 else { throw SummaryError.http(status) }

        let summary = try JSONDecoder().decode(WidgetSummary.self, from: data)
        guard summary.version == WidgetSummary.supportedVersion else { throw SummaryError.unsupportedVersion }
        return summary
    }
}

/// Last good snapshot, stored in the App Group container so a failed refresh renders stale data instead of blank.
enum SnapshotCache {
    private static var fileURL: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: AppGroup.id)?.appendingPathComponent("summary.json")
    }

    static func save(_ summary: WidgetSummary) {
        guard let url = fileURL, let data = try? JSONEncoder().encode(summary) else { return }
        try? data.write(to: url, options: .atomic)
    }

    static func load() -> WidgetSummary? {
        guard let url = fileURL, let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(WidgetSummary.self, from: data)
    }

    static func clear() {
        if let url = fileURL { try? FileManager.default.removeItem(at: url) }
    }
}

extension SummaryClient {
    /// `POST {base}/api/widget/wake` — can take up to ~60s while Render services boot.
    static func wakeAll(_ credentials: Credentials) async throws -> (woken: Int, total: Int) {
        guard var components = URLComponents(string: credentials.baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))) else {
            throw SummaryError.badURL
        }
        components.path = "/api/widget/wake"
        guard let url = components.url else { throw SummaryError.badURL }

        var request = URLRequest(url: url, timeoutInterval: 75)
        request.httpMethod = "POST"
        request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw SummaryError.unauthorized }
        guard status == 200 else { throw SummaryError.http(status) }
        let obj = try JSONSerialization.jsonObject(with: data) as? [String: Int]
        return (obj?["woken"] ?? 0, obj?["total"] ?? 0)
    }
}
