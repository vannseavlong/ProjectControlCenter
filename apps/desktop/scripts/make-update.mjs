/**
 * Packs the built app for the updater inside installed apps, and signs it.
 * Usage: make-update.mjs <version> <folder>, with the key in TAURI_SIGNING_PRIVATE_KEY.
 */
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const [version, out] = process.argv.slice(2);
if (!version || !out) throw new Error("Usage: make-update.mjs <version> <folder>");
if (!process.env.TAURI_SIGNING_PRIVATE_KEY) throw new Error("TAURI_SIGNING_PRIVATE_KEY is not set.");

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = process.env.CARGO_TARGET_DIR ?? join(desktop, "src-tauri/target");
const folder = join(target, "release/bundle/macos");
const app = "Project Control Center.app";
const built = execFileSync("plutil", ["-extract", "CFBundleShortVersionString", "raw", join(folder, app, "Contents/Info.plist")], { encoding: "utf8" }).trim();
if (built !== version) throw new Error(`The app is version ${built}, not ${version}.`);

const name = "Project-Control-Center-mac.app.tar.gz";
const file = join(out, name);
// Without this, tar adds "._" files that break the app's signature.
execFileSync("tar", ["-czf", file, "-C", folder, app], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
execFileSync("pnpm", ["exec", "tauri", "signer", "sign", "--app-version", version, file], { cwd: desktop, stdio: ["ignore", "ignore", "inherit"] });
const signature = readFileSync(`${file}.sig`, "utf8").trim();

// Installed apps refuse an update signed with any other key, and then can't be updated at all.
const config = JSON.parse(readFileSync(join(desktop, "src-tauri/tauri.conf.json"), "utf8"));
const keyId = (text) => Buffer.from(Buffer.from(text, "base64").toString("utf8").split("\n")[1], "base64").subarray(2, 10).toString("hex");
if (keyId(signature) !== keyId(config.plugins.updater.pubkey)) throw new Error("This is not the key the installed apps expect.");

const url = `https://github.com/vannseavlong/ProjectControlCenter/releases/download/desktop-v${version}/${name}`;
const manifest = { version, pub_date: new Date().toISOString(), platforms: { "darwin-aarch64": { url, signature } } };
writeFileSync(join(out, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
process.stdout.write(`${file}\n`);
