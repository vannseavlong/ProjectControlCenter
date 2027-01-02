# PCC-24 Mac app as a download

- **ID:** T-0013
- **Project / priority:** PCC, P5 · **Tier:** T3 (CI that publishes) · **Owner:** agent · **Cost:** $0, GitHub's standard runners are free for public repositories
- **Started / updated:** 2026-12-30 / 2027-01-02

## Problem
Each Mac needed the repository, Rust and Node to build the app.

## Change
- A tag such as `desktop-v0.2.0` on `main` tests, builds and publishes the Mac app as a GitHub release.
- A Download page in the portal shows the newest version, its size and date, and how to install it.
- The app refuses to start the runtime from the disk image or from the temporary copy macOS makes of a download.

## Done when
- [x] Tests, and the disk image made and opened on a Mac
- [x] Independent review: 9 findings (0 high), all fixed, the fixes not reviewed again
- [x] The first release was built by GitHub: `desktop-v0.2.0`, 2026-12-30
- [ ] Downloaded and installed from the portal, and the runtime starts

## Risk and rollback
Delete the release and its tag on GitHub. The page then shows the version before it.

## Known and left
- Not signed by Apple, so macOS asks once per version, and again for the microphone. An Apple Developer account costs $99 a year.
- Whether macOS blocks the runtime inside a downloaded app can only be seen with a real download. The page gives the command for it.
- Apple silicon only. No automatic updates.
