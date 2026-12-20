import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      vscode: new URL("./tests/helpers/vscode-stub.ts", import.meta.url).pathname,
    },
  },
  test: {
    environment: "happy-dom",
    include: ["tests/**/*.test.ts", "extension/tests/**/*.test.ts"],
  },
});
