/**
 * Puts the agent-bridge and the Node that runs this script into src-tauri/runtime, so the app needs
 * neither the repo nor an installed Node.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..");
const bridge = join(desktop, "../agent-bridge");
const out = join(desktop, "src-tauri/runtime");

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 9)) throw new Error("Needs Node 22.9 or newer.");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  entryPoints: { bridge: join(bridge, "src/index.ts"), "sign-in": join(bridge, "src/sign-in-cli.ts") },
  outdir: out,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["better-sqlite3"], // Loads a native file from its own folder.
  // For the CommonJS packages in the bundle.
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  logLevel: "warning",
});

const localDb = createRequire(join(desktop, "../../packages/local-db/package.json"));
const sqlite = dirname(localDb.resolve("better-sqlite3/package.json"));
const sqliteOut = join(out, "node_modules/better-sqlite3");
const native = `prebuilds/${process.platform}-${process.arch}.node`;
mkdirSync(join(sqliteOut, "prebuilds"), { recursive: true });
for (const file of ["package.json", "LICENSE", native]) copyFileSync(join(sqlite, file), join(sqliteOut, file));
cpSync(join(sqlite, "lib"), join(sqliteOut, "lib"), { recursive: true });

const node = join(out, "node");
copyFileSync(process.execPath, node);
chmodSync(node, 0o755);

// Fails here, not on the owner's screen, when this Node needs libraries that are not shipped (Homebrew's does).
const scratch = mkdtempSync(join(tmpdir(), "pcc-bundle-"));
try {
  const check = join(out, "check.cjs");
  writeFileSync(check, 'new (require("better-sqlite3"))(process.argv[2]).exec("create table t (x)");');
  execFileSync(node, ["--env-file-if-exists=none", check, join(scratch, "t.db")], { stdio: "inherit", env: {} });
  rmSync(check);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
process.stdout.write(`runtime bundled with Node ${process.version}\n`);
