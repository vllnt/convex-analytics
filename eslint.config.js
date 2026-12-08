import { convexNode } from "@vllnt/eslint-config/convex-node";

export default [
  { ignores: ["packages/*/dist/**"] },
  ...convexNode,
  {
    // Tests, scripts and config files sit outside the build tsconfig.
    languageOptions: {
      parserOptions: {
        project: "./tsconfig.lint.json",
        projectService: false,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
];
