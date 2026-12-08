/**
 * The package `build` copies the repo-root README.md, LICENSE, llms.txt and docs/ into
 * packages/convex-analytics/. Ask turbo (dry run, nothing is built) how it caches that
 * task, and fail unless every copied root file is a hashed input (so editing it misses the
 * cache) and every copy is a cached output (so a cache hit restores it, not only dist/).
 * Fix: list them under "@vllnt/convex-analytics#build" `inputs` / `outputs` in turbo.json.
 */
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import process from "node:process";

const TASK = "@vllnt/convex-analytics#build";
const copied = [
  "README.md",
  "LICENSE",
  "llms.txt",
  ...readdirSync("docs").map((name) => `docs/${name}`),
];

/** @typedef {{ inputs: Record<string, string>, outputs: string[], taskId: string }} DryRunTask */
const plan = /** @type {{ tasks: DryRunTask[] }} */ (
  JSON.parse(
    execFileSync(
      "pnpm",
      [
        "exec",
        "turbo",
        "run",
        "build",
        "--dry=json",
        "--filter=@vllnt/convex-analytics",
      ],
      {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    ),
  )
);
const task = plan.tasks.find((entry) => entry.taskId === TASK);
if (!task) throw new Error(`turbo dry run has no ${TASK} task`);

/** @param {string} path */
const isOutput = (path) =>
  task.outputs.some(
    (glob) =>
      glob === path ||
      (glob.endsWith("/**") && path.startsWith(glob.slice(0, -2))),
  );

const failures = copied.flatMap((path) => [
  ...(`../../${path}` in task.inputs
    ? []
    : [`root ${path} is not a ${TASK} input`]),
  ...(isOutput(path) ? [] : [`copied ${path} is not a ${TASK} output`]),
]);

if (failures.length > 0) {
  process.stderr.write(failures.map((failure) => `FAIL ${failure}\n`).join(""));
  process.stderr.write(
    `Fix: add the root files to ${TASK} inputs and the copies to its outputs in turbo.json.\n`,
  );
  process.exitCode = 1;
} else {
  process.stdout.write(
    `OK    ${TASK} hashes and caches ${copied.length} copied root files\n`,
  );
}
