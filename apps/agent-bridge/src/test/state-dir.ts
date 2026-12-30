import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Runs before a test file loads `config`, which reads this.
const folder = mkdtempSync(join(tmpdir(), "pcc-bridge-test-"));
process.env.AGENT_BRIDGE_STATE_DIR = folder;
afterAll(() => rmSync(folder, { recursive: true, force: true }));
