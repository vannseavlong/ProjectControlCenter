# PCC-27 Desktop app updates itself

- **Project / priority:** PCC, P5 · **Tier:** T3 (CI that publishes, signing key) · **Owner:** agent · **Cost:** $0
- **Started / updated:** 2027-01-02 / 2027-01-02

## Problem
Each new version had to be downloaded from the portal and moved to Applications, on every Mac.

## Change
- The app checks GitHub at start and every four hours, sends a notification and shows "Update and restart". Also in the menu bar.
- It installs only what is signed with the owner's key for exactly that version. It does not update while agents work.
- The release workflow also publishes the signed update and `latest.json`, and stops when the key is missing or is not the expected one.

## Done when
- [x] A test build updated itself on a Mac, from a local server. It refused a changed download and a wrong version number
- [ ] Independent review
- [ ] Owner added the secret `TAURI_SIGNING_PRIVATE_KEY` and keeps a copy of the key
- [ ] An installed app updated itself to a release from GitHub

## Risk and rollback
Delete a bad release on GitHub: apps then find the one before it, and don't go back by themselves. Publish a fixed, higher version.
A lost key means replacing every installed app by hand once.
