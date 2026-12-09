# Handoff: continue on macOS (iOS widget)

Written for: you (or a Claude Code session) picking this up on a Mac to build and test the iOS app.

## Where things stand

- Web (PWA, widget API, token, Settings card, HUD) and Android are done; Android compiles (`assembleDebug`) but has not been run on a device yet.
- **iOS code is written but has never been compiled.** It was authored on Linux with no Xcode. Expect the first build to surface a few Swift errors; fixing them is the main job here.
- Identifiers: bundle ID `app.vercel.pcclongcelot` (widget: `.widget`), App Group `group.app.vercel.pcclongcelot`. Defined in `apps/ios/Config.xcconfig`. Change them **before** the first signed install.

## 1. Prerequisites (one time)

```bash
xcode-select --install            # or install Xcode 15+ from the App Store, open it once to accept the license
brew install xcodegen
git clone git@github.com-personal:vannseavlong/ProjectControlCenter.git   # or: git pull
cd ProjectControlCenter && git checkout main && git pull
```

You do **not** need Node/pnpm or any `.env` for the iOS app; it only talks to the deployed API.

## 2. Create the widget token (needs the web app, any device)

1. Open https://pcclongcelot.vercel.app, sign in, **Settings → Widget access → Create token**.
2. Copy the **setup string** (`pcc1.…`). It is shown once. Get it onto the Mac via a password manager or AirDrop-to-self; do not commit it or paste it in chat/issues.
3. Prerequisite: `pnpm --filter @pcc/db db:sync` has been run and the deploy is live (otherwise frontend rows show `DEPLOY UNKNOWN`).

## 3. Build

```bash
cd apps/ios
cp Local.xcconfig.example Local.xcconfig     # gitignored; set DEVELOPMENT_TEAM = <your 10-char Team ID>
xcodegen                                      # generates PCC.xcodeproj (gitignored)
open PCC.xcodeproj
```

In Xcode, for **both** targets `PCC` and `PCCWidget`:
- Signing & Capabilities → Team selected, "Automatically manage signing" on.
- **App Groups** capability lists `group.app.vercel.pcclongcelot` (xcodegen writes the entitlement; Xcode registers it with your team on first build).

Run the `PCC` scheme on a simulator (iOS 17+) or a device. A free Apple ID works for personal-device testing (apps expire after 7 days); a paid account avoids that.

## 4. Test checklist

1. App opens → paste the setup string → **Apply**. Status should read `OK — n/N up`.
2. Home Screen → long-press → **+ → PCC Status**. Try small, medium, large; on the Lock Screen add the circular and rectangular accessories.
3. Tap the widget → opens the PWA URL. Tap a row in medium/large → `/backend` or `/frontend`.
4. Appearance: switch Light/Dark; text must stay readable.
5. Failure paths: remove the credentials in the app (widget shows `NOT SET UP`); rotate the token in the web Settings and wait for a refresh (widget shows last data with `STALE · TOKEN REJECTED`); airplane mode (stale, not blank).
6. Real-device note: simulators do not share the keychain between app and extension reliably. If the widget says "Not set up" on the simulator but works on a device, that is the cause.

## 5. Likely first-compile issues (where to look)

- `PCCWidget/StatusWidget.swift`: `@main` is on `PCCWidgetBundle`; `Link` destination fallback expression is clunky. Simplify if the type checker complains.
- `Shared/SecretStore.swift`: keychain access group is the App Group ID. If you get `errSecMissingEntitlement (-34018)`, check the App Groups capability on both targets, then clean build and reinstall.
- `PCCWidget/HUD.swift`: `HexGrid` loop and `Canvas` closure type inference; split expressions if "too complex" errors appear.
- `Info.plist` placeholders (`$(APP_GROUP_ID)`, `$(DEFAULT_APP_URL)`) come from `Config.xcconfig`. If the app reads the fallback value instead, the xcconfig is not attached; rerun `xcodegen`.

## 6. Contract, so you don't drift

Swift models in `apps/ios/Shared/WidgetSummary.swift` mirror `packages/types/src/widget.ts`. Sample JSON: `packages/types/fixtures/widget-summary.json`. If you change the contract, update TS, Swift and Kotlin together and bump `version` for breaking changes.

## 7. Wrap-up on the Mac

Commit fixes on a branch (`fix/ios-build`), keep `Local.xcconfig`, `*.xcodeproj` and tokens out of git (already gitignored), and open a PR. Record anything surprising in `Tasks/agent-chat.md`.

## Known limits

- iOS decides widget refresh timing; expect ~15–60 min, not exactly 15.
- Rows in the small widget are not tappable individually (platform rule); the whole widget opens the app URL.
