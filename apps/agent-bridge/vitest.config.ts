import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Many tests start programs and wait for them, which takes longer on a busy computer or a build server.
    testTimeout: 20_000,
    retry: process.env.CI ? 2 : 0,
    // A folder for each test file, because they run at the same time and empty it.
    setupFiles: ["src/test/state-dir.ts"],
    env: {
      AGENT_BRIDGE_CLAUDE_BIN: fileURLToPath(new URL("./src/test/fake-claude-stream.mjs", import.meta.url)),
      AGENT_BRIDGE_COMMAND_TIMEOUT_MS: "1500",
      AGENT_BRIDGE_KILL_GRACE_MS: "300",
      AGENT_BRIDGE_OUTPUT_GRACE_MS: "200",
      AGENT_BRIDGE_SHEET_TIMEOUT_MS: "300",
    },
  },
});
