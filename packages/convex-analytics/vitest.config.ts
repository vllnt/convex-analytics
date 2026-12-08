import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      include: [
        "src/shared.ts",
        "src/web/index.ts",
        "src/react/index.tsx",
        "src/client/index.ts",
        "src/component/mutations.ts",
        "src/component/queries.ts",
        "src/component/internal_mutations.ts",
        "src/component/crons.ts",
        "src/component/http.ts",
        "src/component/validators.ts",
      ],
      provider: "v8",
      thresholds: {
        branches: 100,
        functions: 100,
        lines: 100,
        statements: 100,
      },
    },
    // Shared dev hosts: keep test parallelism low.
    maxWorkers: 2,
    projects: [
      {
        test: {
          environment: "edge-runtime",
          include: ["tests/**/*.test.ts"],
          name: "backend",
          server: { deps: { inline: ["convex-test"] } },
          testTimeout: 30_000,
        },
      },
      {
        test: {
          environment: "jsdom",
          include: ["tests/**/*.test.tsx"],
          name: "react",
        },
      },
    ],
  },
});
