/**
 * Pack this package, install the tarball with the repo's pinned pnpm (under the repo's
 * release-age rule) in a temporary project, and check what a consumer gets under
 * node_modules/@vllnt/convex-analytics/:
 * the required docs and entry points are present, contributor and internal files are absent, and every
 * relative link in llms.txt, README.md and docs/*.md resolves inside the installed package.
 * It imports every `exports` entry with plain Node and type-checks a strict `nodenext`
 * consumer that imports from every entry. Then it runs the documentation contract (check-documentation.mjs) on the installed docs and
 * type-checks every README and docs example against the installed package and the lowest
 * supported `convex`.
 *
 * Run after `pnpm build` (the build copies README, LICENSE, llms.txt and docs/ in).
 */
import { execFileSync } from "node:child_process";
import console from "node:console";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { checkDocumentation, compileExamples } from "./check-documentation.mjs";

const REQUIRED = new Set([
  "package.json",
  "README.md",
  "LICENSE",
  "CHANGELOG.md",
  "llms.txt",
  "docs/quick-start.md",
  "docs/client-sdk.md",
  "docs/schema.md",
  "docs/api-reference.md",
  "docs/web-preset.md",
  "docs/react.md",
  "docs/multi-product.md",
  "docs/architecture.md",
  "dist/client/index.js",
  "dist/component/convex.config.js",
  "src/client/index.ts",
]);
const FORBIDDEN = [
  "AGENTS.md",
  "CLAUDE.md",
  "ROADMAP.md",
  "CONTRIBUTING.md",
  "docs/REBUILD.md",
  // A duplicate build of src/test.ts; the ./test entry points at the source.
  "dist/test.js",
  "tests",
  "specs",
];
/** Installed next to the tarball so the doc examples compile; convex is the lowest supported peer. */
const EXAMPLE_DEPENDENCIES = [
  "convex@1.45.0",
  "convex-test@0.0.73",
  "vite@8.3.8",
  "vitest@5.1.1",
  "react@19.3.1",
  "@types/react@19.3.0",
];
/**
 * What a consumer imports from each `exports` entry (every key except ./package.json).
 * `values` must exist at runtime and type-check; `types` are only type-checked. An entry
 * without a row fails, so a new export gets a consumer import.
 */
/** @type {Record<string, { types?: string[], values?: string[] }>} */
const ENTRY_IMPORTS = {
  ".": { values: ["AnalyticsClient"] },
  "./_generated/component.js": { types: ["ComponentApi"] },
  "./convex.config": { values: ["default"] },
  "./convex.config.js": { values: ["default"] },
  "./react": { values: ["useMetric", "useTop", "useTimeseries", "useUniques"] },
  "./test": { values: ["default", "register"] },
  "./web": {
    values: [
      "webDimensions",
      "parseUserAgent",
      "geoFromHeaders",
      "trackPageview",
    ],
  },
};
/** Entries plain Node cannot import, so they are only type-checked. Any other import failure fails. */
const TYPE_CHECK_ONLY = new Set([
  // Points at TypeScript source (src/test.ts) for convex-test under Vite.
  "./test",
  // @convex-dev/batch-worker 0.3.5 (under @convex-dev/rate-limiter) imports "./logging" without
  // an extension: Convex's bundler resolves it, plain Node ESM does not.
  "./convex.config",
  "./convex.config.js",
  // Types only: the entry has no runtime file.
  "./_generated/component.js",
]);
/** Run with `node --input-type=module --eval`: argv is the specifier, then the runtime names. */
const RUNTIME_PROBE = `const [specifier, ...names] = process.argv.slice(1);
const module = await import(specifier);
const missing = names.filter((name) => module[name] === undefined);
if (missing.length > 0) throw new Error(\`missing runtime export(s): \${missing.join(", ")}\`);`;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const REPO_BLOB =
  /^https:\/\/github\.com\/vllnt\/convex-analytics\/blob\/[^/]+\/(.+)$/;

const packageDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporary = mkdtempSync(join(tmpdir(), "convex-analytics-consumer-"));
const failures = [];

/**
 * The `minimumReleaseAge` and `minimumReleaseAgeExclude` lines of a pnpm-workspace.yaml,
 * re-emitted so the temporary install cannot drift from the repo rule.
 * @param {string} file @returns {string}
 */
function releaseAgeRule(file) {
  const text = readFileSync(file, "utf8");
  const age = /^minimumReleaseAge:[ \t]*(\d+)[ \t]*$/mu.exec(text)?.[1];
  const list =
    /^minimumReleaseAgeExclude:[ \t]*\n((?:[ \t]+-.*(?:\n|$))+)/mu.exec(
      text,
    )?.[1];
  if (age === undefined || list === undefined) {
    throw new Error(
      `${file}: expected minimumReleaseAge and a minimumReleaseAgeExclude list`,
    );
  }
  const excluded = [
    ...list.matchAll(/^[ \t]+-[ \t]*["']?([^"'\s#]+)["']?/gmu),
  ].map((match) => `  - "${String(match[1])}"`);
  return `minimumReleaseAge: ${age}\nminimumReleaseAgeExclude:\n${excluded.join("\n")}\n`;
}

/**
 * The root package.json `packageManager` (`pnpm@<exact version>`), so the temporary project
 * installs with the repo's pnpm. Without it, Corepack would fetch the newest pnpm, which can
 * be younger than the release-age rule.
 * @param {string} file @returns {{ packageManager: string, version: string }}
 */
function pinnedPnpm(file) {
  const { packageManager } = /** @type {{ packageManager?: unknown }} */ (
    JSON.parse(readFileSync(file, "utf8"))
  );
  const version = /^pnpm@(\d+\.\d+\.\d+)$/u.exec(String(packageManager))?.[1];
  if (version === undefined) {
    throw new Error(
      `${file}: expected "packageManager": "pnpm@<x.y.z>", got ${JSON.stringify(packageManager)}`,
    );
  }
  return { packageManager: `pnpm@${version}`, version };
}

/** @param {string} directory @returns {string[]} */
function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules") return [];
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

/**
 * The problem with one markdown link target, if any.
 * @param {string} installed @param {string} file @param {string} target @returns {string[]}
 */
function linkProblems(installed, file, target) {
  const blob = REPO_BLOB.exec(target);
  if (blob) {
    const path = String(blob[1])
      .replace(/^packages\/convex-analytics\//, "")
      .replace(/#.*$/, "");
    return REQUIRED.has(path)
      ? [`${file}: link to shipped ${path} must be relative`]
      : [];
  }
  if (/^[a-z]+:/i.test(target) || target.startsWith("#")) return [];
  const resolved = resolve(
    installed,
    dirname(file),
    target.replace(/#.*$/, ""),
  );
  return resolved.startsWith(installed + sep) && existsSync(resolved)
    ? []
    : [`${file}: link ${target} does not resolve inside the package`];
}

/** @param {string} installed @param {string} file @returns {string[]} */
function checkLinks(installed, file) {
  const text = readFileSync(join(installed, file), "utf8");
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)].flatMap(([, target]) =>
    linkProblems(installed, file, String(target)),
  );
}

/**
 * Import one entry point with plain Node in the consumer project.
 * @param {string} consumer
 * @param {{ key: string, specifier: string, values: string[] }} entry
 * @returns {string[]} failures
 */
function importProblems(consumer, { key, specifier, values }) {
  try {
    execFileSync(
      process.execPath,
      ["--input-type=module", "--eval", RUNTIME_PROBE, specifier, ...values],
      {
        cwd: consumer,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return [];
  } catch (error) {
    const { message, stderr } =
      /** @type {{ message: unknown, stderr: unknown }} */ (error);
    const reason =
      /^\w*Error.*$/mu.exec(String(stderr))?.[0] ?? String(message);
    return [`entry point ${key}: plain Node import failed: ${reason}`];
  }
}

/**
 * The consumer's re-export lines for one entry point, with names made unique by its index.
 * @param {number} index @param {string} specifier
 * @param {{ types?: string[], values?: string[] }} imports
 * @returns {string[]}
 */
function consumerLines(index, specifier, imports) {
  const values = imports.values ?? [];
  /** @param {string} exported */
  const alias = (exported) => `${exported} as e${String(index)}_${exported}`;
  return [
    ...(values.length > 0
      ? [`export { ${values.map(alias).join(", ")} } from "${specifier}";`]
      : []),
    ...(imports.types
      ? [
          `export type { ${imports.types.map(alias).join(", ")} } from "${specifier}";`,
        ]
      : []),
  ];
}

/**
 * The consumer lines for every entry point, and the entries with no ENTRY_IMPORTS row.
 * Entries plain Node can import are imported on the way (except TYPE_CHECK_ONLY).
 * @param {string} consumer @param {string} name @param {string[]} entries
 * @returns {{ lines: string[], problems: string[] }}
 */
function entryPointLines(consumer, name, entries) {
  const results = entries.map((key, index) => {
    const imports = ENTRY_IMPORTS[key];
    if (imports === undefined) {
      return {
        lines: [],
        problems: [
          `entry point ${key} has no ENTRY_IMPORTS row in test-package.mjs`,
        ],
      };
    }
    const specifier = key === "." ? name : `${name}/${key.slice(2)}`;
    const values = imports.values ?? [];
    const lines = consumerLines(index, specifier, imports);
    const problems = TYPE_CHECK_ONLY.has(key)
      ? []
      : importProblems(consumer, { key, specifier, values });
    return { lines, problems };
  });
  return {
    lines: results.flatMap((result) => result.lines),
    problems: results.flatMap((result) => result.problems),
  };
}

/**
 * Where a diagnostic is, its message, and whether it comes from another package (ignored).
 * @param {string} consumer @param {string[]} own @param {ts.Diagnostic} diagnostic
 * @returns {{ isIgnored: boolean, message: string, where: string }}
 */
function describeDiagnostic(consumer, own, diagnostic) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
  const where =
    diagnostic.file && diagnostic.start !== undefined
      ? `${relative(consumer, diagnostic.file.fileName)}:${String(diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1)}`
      : "tsc";
  const path = diagnostic.file && realpathSync(diagnostic.file.fileName);
  const isIgnored = Boolean(
    path && !own.some((prefix) => path.startsWith(prefix)),
  );
  return { isIgnored, message, where };
}

/**
 * Write the consumer file and type-check it. skipLibCheck stays off so errors in the installed package's
 * own .d.ts files fail; errors in other packages' declarations are returned as ignored notes.
 * @param {string} installed @param {string} consumer @param {string[]} lines
 * @returns {{ ignored: string[], problems: string[] }}
 */
function typeCheckConsumer(installed, consumer, lines) {
  const file = join(consumer, "entry-point-consumer", "index.ts");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${lines.join("\n")}\n`);
  const program = ts.createProgram([file], {
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
  });
  const own = [realpathSync(installed) + sep, realpathSync(file)];
  const diagnostics = ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) => describeDiagnostic(consumer, own, diagnostic));
  return {
    ignored: diagnostics
      .filter((diagnostic) => diagnostic.isIgnored)
      .map(({ message, where }) => `${where}: ${message}`),
    problems: diagnostics
      .filter((diagnostic) => !diagnostic.isIgnored)
      .map(({ message, where }) => `entry-point consumer ${where}: ${message}`),
  };
}

/**
 * Print the entry-point summary (when nothing failed) and the ignored notes.
 * @param {number} count @param {boolean} passed @param {string[]} ignored
 */
function reportEntryPoints(count, passed, ignored) {
  if (passed) {
    console.info(
      `OK    entry points: ${String(count - TYPE_CHECK_ONLY.size)} imported with Node, ${String(count)} type-checked (nodenext, strict)`,
    );
  }
  if (ignored.length > 0) {
    console.info(
      ignored
        .map(
          (note) =>
            `NOTE  entry-point consumer: ignored, not in this package: ${note}`,
        )
        .join("\n"),
    );
  }
}

/**
 * Import every entry point with plain Node (except TYPE_CHECK_ONLY) and type-check a strict
 * nodenext consumer that imports from every entry point.
 * @param {string} installed @param {string} consumer @returns {string[]} failures
 */
function checkEntryPoints(installed, consumer) {
  const { exports, name } =
    /** @type {{ exports: Record<string, unknown>, name: string }} */ (
      JSON.parse(readFileSync(join(installed, "package.json"), "utf8"))
    );
  const entries = Object.keys(exports).filter(
    (key) => key !== "./package.json",
  );
  const unlisted = [...Object.keys(ENTRY_IMPORTS), ...TYPE_CHECK_ONLY]
    .filter((key) => !entries.includes(key))
    .map(
      (key) =>
        `entry point ${key} is listed in test-package.mjs but not in exports`,
    );
  const { lines, problems: imported } = entryPointLines(
    consumer,
    name,
    entries,
  );
  const { ignored, problems: typed } = typeCheckConsumer(
    installed,
    consumer,
    lines,
  );
  const problems = [...unlisted, ...imported, ...typed];
  reportEntryPoints(entries.length, problems.length === 0, ignored);
  return problems;
}

try {
  const packed = /** @type {{ filename: string }[]} */ (
    JSON.parse(
      execFileSync(
        "npm",
        ["pack", "--ignore-scripts", "--json", "--pack-destination", temporary],
        {
          cwd: packageDirectory,
          encoding: "utf8",
        },
      ),
    )
  );
  const tarball = join(temporary, String(packed[0]?.filename));
  const pnpm = pinnedPnpm(join(packageDirectory, "..", "..", "package.json"));
  writeFileSync(
    join(temporary, "package.json"),
    JSON.stringify({
      packageManager: pnpm.packageManager,
      private: true,
      type: "module",
    }),
  );
  // No lockfile here, so versions resolve fresh: pnpm applies the repo's release-age rule
  // (npm ignores it). Peers are neither auto-installed nor strict, as with --legacy-peer-deps.
  const workspace = `${releaseAgeRule(join(packageDirectory, "..", "..", "pnpm-workspace.yaml"))}autoInstallPeers: false\nstrictPeerDependencies: false\n`;
  writeFileSync(join(temporary, "pnpm-workspace.yaml"), workspace);
  console.info(`temporary pnpm-workspace.yaml:\n${workspace}`);
  const used = execFileSync("pnpm", ["--version"], {
    cwd: temporary,
    encoding: "utf8",
  }).trim();
  if (used !== pnpm.version) {
    throw new Error(
      `temporary install would use pnpm ${used}, but packageManager pins ${pnpm.version}`,
    );
  }
  console.info(
    `OK    temporary install uses pnpm ${used} (${pnpm.packageManager})`,
  );
  execFileSync(
    "pnpm",
    [
      "add",
      tarball,
      ...EXAMPLE_DEPENDENCIES,
      "--ignore-scripts",
      "--loglevel=error",
    ],
    {
      cwd: temporary,
      stdio: "inherit",
    },
  );

  const installed = join(
    temporary,
    "node_modules",
    "@vllnt",
    "convex-analytics",
  );
  const documentationFiles = existsSync(join(installed, "docs"))
    ? readdirSync(join(installed, "docs")).map((name) => `docs/${name}`)
    : [];
  failures.push(
    ...[...REQUIRED]
      .filter((path) => !existsSync(join(installed, path)))
      .map((path) => `missing required file: ${path}`),
    ...FORBIDDEN.filter((path) => existsSync(join(installed, path))).map(
      (path) => `internal file shipped: ${path}`,
    ),
    ...walk(installed)
      .filter((path) => TEST_FILE.test(path))
      .map((path) => `test file shipped: ${relative(installed, path)}`),
    ...["llms.txt", "README.md", ...documentationFiles]
      .filter((file) => existsSync(join(installed, file)))
      .flatMap((file) => checkLinks(installed, file)),
  );
  failures.push(...checkEntryPoints(installed, temporary));
  const documentation = checkDocumentation(installed, temporary);
  failures.push(...documentation.failures);
  failures.push(
    ...compileExamples(installed, temporary, documentation.examples),
  );
} finally {
  rmSync(temporary, { force: true, recursive: true });
}

if (failures.length > 0) {
  console.error(failures.map((failure) => `FAIL ${failure}`).join("\n"));
  process.exitCode = 1;
} else {
  console.info(
    `OK    package contents: ${String(REQUIRED.size)} required files, links resolve`,
  );
  console.info("OK    documentation contract and examples type-check");
}
