import { spawnSync } from "node:child_process";
import { mkdirSync, rmdirSync } from "node:fs";
import process from "node:process";

const syntheticFunctionsDirectory = "convex";
let createdSyntheticDirectory = false;

try {
  try {
    mkdirSync(syntheticFunctionsDirectory);
    createdSyntheticDirectory = true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }

  const forwardedArguments = process.argv.slice(2);
  if (forwardedArguments[0] === "--") forwardedArguments.shift();

  const result = spawnSync(
    "convex",
    ["codegen", "--component-dir", "./src/component", ...forwardedArguments],
    { stdio: "inherit" },
  );

  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  if (createdSyntheticDirectory) rmdirSync(syntheticFunctionsDirectory);
}
