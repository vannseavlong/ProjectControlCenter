import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    env: {
      AGENT_BRIDGE_CLAUDE_BIN: fileURLToPath(new URL("./src/test/fake-claude-stream.mjs", import.meta.url)),
      AGENT_BRIDGE_STATE_DIR: join(tmpdir(), `pcc-bridge-test-${process.pid}`),
      AGENT_BRIDGE_COMMAND_TIMEOUT_MS: "1500",
      AGENT_BRIDGE_KILL_GRACE_MS: "300",
      AGENT_BRIDGE_OUTPUT_GRACE_MS: "200",
      AGENT_BRIDGE_SHEET_TIMEOUT_MS: "300",
    },
  },
});
