import Foundation
import Security

/// Reads the App Group identifier injected into Info.plist from Config.xcconfig.
enum AppGroup {
    static var id: String {
        (Bundle.main.object(forInfoDictionaryKey: "PCCAppGroup") as? String) ?? "group.app.vercel.pcclongcelot"
    }
    static var defaultURL: String {
        (Bundle.main.object(forInfoDictionaryKey: "PCCDefaultURL") as? String) ?? "https://pcclongcelot.vercel.app"
    }
}

struct Credentials: Equatable {
    var baseURL: String
    var token: String
}

/// Keychain storage shared between the app and the widget through the App Group access group.
enum SecretStore {
    private static let service = "pcc.widget"
    private static let urlAccount = "api-url"
    private static let tokenAccount = "api-token"

    static func load() -> Credentials? {
        guard let url = read(urlAccount), let token = read(tokenAccount), !url.isEmpty, !token.isEmpty else { return nil }
        return Credentials(baseURL: url, token: token)
    }

    static func save(_ credentials: Credentials) throws {
        try write(urlAccount, credentials.baseURL)
        try write(tokenAccount, credentials.token)
    }

    static func clear() {
        delete(urlAccount)
        delete(tokenAccount)
    }

    private static func query(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: AppGroup.id,
        ]
    }

    private static func read(_ account: String) -> String? {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func write(_ account: String, _ value: String) throws {
        delete(account)
        var q = query(account)
        q[kSecValueData as String] = Data(value.utf8)
        // Widgets run while the device is locked, so the item must be readable after first unlock.
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        let status = SecItemAdd(q as CFDictionary, nil)
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    private static func delete(_ account: String) {
        SecItemDelete(query(account) as CFDictionary)
    }
}

/// Parses the `pcc1.<base64url({url,token})>` string produced by Settings → Widget access.
enum SetupString {
    static func parse(_ raw: String) -> Credentials? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("pcc1.") else { return nil }
        var b64 = String(trimmed.dropFirst(5)).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while b64.count % 4 != 0 { b64 += "=" }
        guard let data = Data(base64Encoded: b64),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: String],
              let url = obj["url"], let token = obj["token"] else { return nil }
        return Credentials(baseURL: url, token: token)
    }
}
