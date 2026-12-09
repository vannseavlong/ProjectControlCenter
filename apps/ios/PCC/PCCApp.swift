import SwiftUI
import WidgetKit

@main
struct PCCApp: App {
    var body: some Scene {
        WindowGroup { SetupView() }
    }
}

struct SetupView: View {
    @State private var url = SecretStore.load()?.baseURL ?? AppGroup.defaultURL
    @State private var token = ""
    @State private var setupString = ""
    @State private var status = SecretStore.load() == nil ? "Not configured" : "Configured"
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Quick setup") {
                    TextField("Paste setup string (pcc1.…)", text: $setupString, axis: .vertical)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .font(.system(.footnote, design: .monospaced))
                    Button("Apply") { applySetupString() }.disabled(setupString.isEmpty)
                }
                Section("Manual") {
                    TextField("App URL", text: $url)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                    SecureField("Widget token (pcc_w_…)", text: $token)
                }
                Section {
                    Button(busy ? "Testing…" : "Save & test connection") { Task { await saveAndTest() } }
                        .disabled(busy || token.isEmpty)
                    Button("Remove credentials", role: .destructive) {
                        SecretStore.clear(); SnapshotCache.clear()
                        WidgetCenter.shared.reloadAllTimelines()
                        status = "Not configured"; token = ""
                    }
                }
                Section("Status") { Text(status).font(.system(.footnote, design: .monospaced)) }
                Section {
                    Text("Create the token in the web app: Settings → Widget access. Then long-press the Home Screen → + → PCC Status.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            .navigationTitle("PCC Widgets")
        }
    }

    private func applySetupString() {
        guard let c = SetupString.parse(setupString) else { status = "Invalid setup string"; return }
        url = c.baseURL; token = c.token; setupString = ""
        Task { await saveAndTest() }
    }

    private func saveAndTest() async {
        busy = true; defer { busy = false }
        let credentials = Credentials(baseURL: url.trimmingCharacters(in: .whitespaces), token: token.trimmingCharacters(in: .whitespaces))
        do {
            let summary = try await SummaryClient.fetch(credentials)
            try SecretStore.save(credentials)
            SnapshotCache.save(summary)
            token = ""
            status = "OK — \(summary.totals.up)/\(summary.totals.projects) up"
            WidgetCenter.shared.reloadAllTimelines()
        } catch {
            status = "Failed: \(error.localizedDescription)"
        }
    }
}
