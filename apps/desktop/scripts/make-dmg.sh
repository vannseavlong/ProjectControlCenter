#!/bin/bash
# Puts the built app into a disk image, next to a link to Applications to drag it to.
# Usage: make-dmg.sh <version> <file.dmg>
set -euo pipefail
version="$1"
out="$2"
name="Project Control Center"
app="${CARGO_TARGET_DIR:-$(dirname "$0")/../src-tauri/target}/release/bundle/macos/$name.app"

built="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
[ "$built" = "$version" ] || { echo "The app is version $built, not $version" >&2; exit 1; }
codesign --verify --deep --strict "$app"

folder="$(mktemp -d)"
trap 'rm -rf "$folder"' EXIT
chmod 755 "$folder"
ditto "$app" "$folder/$name.app"
ln -s /Applications "$folder/Applications"
# macOS sometimes answers "Resource busy", mostly on build servers.
for try in 1 2 3 4 5; do
  hdiutil create -ov -fs HFS+ -format UDZO -volname "$name" -srcfolder "$folder" "$out" && break
  [ "$try" -lt 5 ] || exit 1
  sleep 5
done
hdiutil verify -quiet "$out"
echo "$out"
