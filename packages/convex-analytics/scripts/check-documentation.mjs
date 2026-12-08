/**
 * Agent-first documentation contract, checked on the installed tarball (what consumers get).
 * Adapted from the @vllnt/convex-buckets reference. Run by test-package.mjs:
 *
 *   const examples = checkDocumentation(installed, consumer); // static checks
 *   compileExamples(installed, consumer, examples);           // tsc on README + docs examples
 *
 * Both return a list of failure messages; an empty list means the docs pass.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";

import ts from "typescript";

/** README `##` sections, in this order. */
export const SECTIONS = [
  "For coding agents",
  "When to use",
  "Install",
  "Quick start",
  "API",
  "Common tasks",
  "Errors and fixes",
  "Limits and gotchas",
  "Compatibility",
  "Testing",
  "Security",
  "Related packages",
  "Contributing",
  "Links",
  "License",
];
const FIRST_LINES = 40;
const OSS = "https://oss.vllnt.com";
const PATH_COMMENT = /^\/\/ (\S+\.tsx?)\n/u;
const COMPILED = new Set(["ts", "tsx"]);
/**
 * The phrase Limits and gotchas must contain for each hard cap in the component, keyed by
 * `<enclosing export or constant>:<cap>`. Matched after collapsing whitespace and removing
 * thousands separators; the cap may not be followed by another digit.
 */
export const CAP_PHRASES = {
  "BACKFILL_READ_CAP:30000":
    "`backfill` reads at most 30001 events and throws if there are more than 30000",
  "BACKFILL_WRITE_CAP:15000": "the new rows it writes pass 15000",
  "DISTRIBUTION_EVENT_CAP:30000": "`distribution` reads at most 30000 events",
  "FUNNEL_READ_CAP:30000":
    "`funnel` reads at most 10000 events per step and 30000 events in total",
  "FUNNEL_STEP_CAP:10000": "`funnel` reads at most 10000 events per step",
  "LIST_PAGE_CAP:1000": "`list` clamps `numItems` to 1000",
  "MAINTENANCE_CAP:500": "at most 500 rows per run",
  "REF_LENGTH_CAP:512":
    "Writes accept at most 512 characters (Unicode code points)",
  "retention:30": "caps `periods` at 30",
  "RETENTION_SUBJECT_CAP:10000": "`retention` reads at most 10000 subjects",
  "ROLLUP_READ_CAP:10000":
    "`metric` (except the lifetime counter), `top` and `timeseries` read at most 10000 rollup rows",
  "SCOPE_BATCH:100": "page through scopes 100 at a time",
  "top:100": "`top`: `limit` defaults to 20 and is capped at 100",
  "UNIQUES_SUBJECT_CAP:10000": "`uniques` reads at most 10000 subjects",
};
/** The retired vllnt domain, built from parts so this file does not contain it. */
const RETIRED_DOMAIN = new RegExp(["vllnt", "ai"].join(String.raw`\.`), "iu");

/** @param {string} name package name without the scope */
export const footer = (name) =>
  `---\n\nPart of [vllnt open source](${OSS}) · [Package page](${OSS}/packages/${name}) · [vllnt.com](https://vllnt.com) · Built by [bntvllnt](https://bntvllnt.com)\n`;

/** @param {string} name package name without the scope */
export const ecosystem = (name) =>
  [
    "## Ecosystem\n",
    `- [Package page](${OSS}/packages/${name})`,
    `- [Release feed](${OSS}/packages/${name}/rss.xml)`,
    `- [All @vllnt packages](${OSS}/llms.txt)`,
    "- [Search vllnt packages and docs](https://index.vllnt.com)",
    "- [vllnt](https://vllnt.com/llms.txt)",
    "- [Author](https://bntvllnt.com)\n",
  ].join("\n");

/** Body of the README `## Links` section. @param {string} name @param {string} repository */
export const links = (name, repository) =>
  [
    `- Docs and changelog: [oss.vllnt.com/packages/${name}](${OSS}/packages/${name}) · [release feed](${OSS}/packages/${name}/rss.xml)`,
    `- All @vllnt packages: [oss.vllnt.com](${OSS}) · [search packages and docs on index.vllnt.com](https://index.vllnt.com)`,
    `- Source and issues: [GitHub](${repository}) · [issues](${repository}/issues) · [npm](https://www.npmjs.com/package/@vllnt/${name})`,
    "- Questions and updates: [Discord](https://bntvllnt.com/discord) · [X @bntvllnt](https://x.com/bntvllnt)",
    "- Company and author: [vllnt.com](https://vllnt.com) · [bntvllnt.com](https://bntvllnt.com) · [GitHub @bntvllnt](https://github.com/bntvllnt) · [LinkedIn](https://linkedin.com/in/bntvllnt)",
    "- Sponsor: [GitHub Sponsors](https://github.com/sponsors/bntvllnt)",
  ].join("\n");

/** GitHub heading anchor. @param {string} heading */
export const slug = (heading) =>
  heading
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s_-]/gu, "")
    .replaceAll(/\s/gu, "-");

/**
 * Fenced code blocks with 1-based start lines.
 * @param {string} text
 * @returns {{ blocks: { code: string, lang: string, line: number }[], unclosed: boolean }}
 */
export function codeBlocks(text) {
  /** @type {{ code: string, lang: string, line: number }[]} */
  const blocks = [];
  /** @type {{ lang: string, line: number, lines: string[] } | undefined} */
  let open;
  text.split("\n").forEach((line, index) => {
    if (!line.startsWith("```")) {
      open?.lines.push(line);
      return;
    }
    if (open === undefined) {
      open = { lang: line.slice(3).trim(), line: index + 1, lines: [] };
      return;
    }
    blocks.push({
      code: open.lines.join("\n"),
      lang: open.lang,
      line: open.line,
    });
    open = undefined;
  });
  return { blocks, unclosed: open !== undefined };
}

/** Lines outside code blocks, 1-based. @param {string} text */
function linesOutsideCode(text) {
  const inCode = new Set(
    codeBlocks(text).blocks.flatMap(({ code, line }) =>
      Array.from(
        { length: code.split("\n").length + 2 },
        (_, offset) => line + offset,
      ),
    ),
  );
  return text
    .split("\n")
    .map((content, index) => ({ content, line: index + 1 }))
    .filter(({ line }) => !inCode.has(line));
}

/** Heading anchors, skipping `#` lines in code blocks. @param {string} text */
function anchors(text) {
  /** @type {Map<string, number>} */
  const seen = new Map();
  const headings = linesOutsideCode(text).flatMap(
    ({ content }) => /^#{1,6}\s+(.+)$/u.exec(content)?.slice(1) ?? [],
  );
  return new Set(
    headings.map((heading) => {
      const base = slug(heading);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      return count === 0 ? base : `${base}-${String(count)}`;
    }),
  );
}

/** `##` sections outside code blocks. @param {string} text */
function sections(text) {
  const lines = text.split("\n");
  const heads = linesOutsideCode(text).filter(({ content }) =>
    content.startsWith("## "),
  );
  return heads.map((head, index) => ({
    body: lines
      .slice(head.line, (heads[index + 1]?.line ?? lines.length + 1) - 1)
      .join("\n"),
    line: head.line,
    name: head.content.slice(3).trim(),
  }));
}

/** Files under a directory, skipping nested node_modules. @param {string} directory @returns {string[]} */
function filesUnder(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules") return [];
    const path = join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

/** Shipped docs keyed by package-relative path. @param {string} installed */
function readTexts(installed) {
  const documentationFiles = readdirSync(join(installed, "docs"))
    .filter((file) => file.endsWith(".md"))
    .map((file) => `docs/${file}`);
  return Object.fromEntries(
    ["README.md", "llms.txt", ...documentationFiles].map((file) => [
      file,
      readFileSync(join(installed, file), "utf8"),
    ]),
  );
}

/** @typedef {(ok: boolean, message: string) => void} Expect */
/**
 * The package.json fields the contract reads.
 * @typedef {{ author?: { url?: unknown }, bugs?: { url?: unknown }, description?: unknown, exports: Record<string, unknown>, funding?: { url?: unknown }, homepage?: unknown, keywords?: unknown, license?: unknown, name: string, peerDependencies?: { convex?: unknown }, repository?: { url?: unknown } }} Metadata
 */
/**
 * What every check reads: the installed docs, package.json and the failure collector.
 * @typedef {{ description: string, expect: Expect, metadata: Metadata, name: string, parts: { body: string, line: number, name: string }[], readme: string, section: (title: string) => string, texts: Record<string, string> }} Context
 */
/** @typedef {{ code: string, file: string, line: number, path: string }} Example */

/** @param {string} installed @returns {Metadata} */
function readMetadata(installed) {
  const metadata = /** @type {Metadata} */ (
    JSON.parse(readFileSync(join(installed, "package.json"), "utf8"))
  );
  return metadata;
}

/**
 * Package metadata: one searchable sentence, 8-12 keywords, the shared link fields.
 * Returns the repository URL without `git+` and `.git`.
 * @param {Context} context
 */
function checkMetadata({ description, expect, metadata, name }) {
  expect(
    description.length > 0 && description.length <= 160,
    "package.json description: 1 to 160 characters",
  );
  expect(
    !/vllnt/iu.test(description),
    "package.json description must not mention vllnt",
  );
  const keywords = Array.isArray(metadata.keywords) ? metadata.keywords : [];
  expect(
    new Set(keywords).size === keywords.length,
    "package.json keywords repeat",
  );
  expect(
    keywords.length >= 8 && keywords.length <= 12,
    "package.json: 8 to 12 keywords",
  );
  expect(
    metadata.homepage === `${OSS}/packages/${name}`,
    `package.json homepage must be ${OSS}/packages/${name}`,
  );
  return checkLinkFields(expect, metadata);
}

/** @param {Expect} expect @param {Metadata} metadata @returns {string} the repository URL */
function checkLinkFields(expect, metadata) {
  expect(typeof metadata.bugs?.url === "string", "package.json needs bugs.url");
  expect(
    typeof metadata.funding?.url === "string",
    "package.json needs funding.url",
  );
  expect(
    metadata.author?.url === "https://bntvllnt.com",
    "package.json author.url must be https://bntvllnt.com",
  );
  expect(typeof metadata.license === "string", "package.json needs license");
  const source = String(metadata.repository?.url ?? "");
  expect(source.length > 0, "package.json needs repository.url");
  return source.replace(/^git\+/u, "").replace(/\.git$/u, "");
}

/**
 * Title, one sentence equal to the description, fixed sections in order, none empty.
 * @param {Context} context
 */
function checkReadmeShape(context) {
  const { description, expect, metadata, readme } = context;
  expect(
    readme.startsWith(`# ${metadata.name}\n\n`),
    "README must start with # <package name> and a blank line",
  );
  const intro = readme.split("\n\n")[1]?.replaceAll(/\s*\n\s*/gu, " ") ?? "";
  expect(
    intro === description,
    "README line under the title must equal the package.json description",
  );
  checkSections(context);
}

/**
 * The fixed `##` sections in order, none empty; For coding agents is short.
 * @param {Context} context
 */
function checkSections({ expect, parts, section }) {
  const names = parts.map((part) => part.name);
  expect(
    JSON.stringify(names) === JSON.stringify(SECTIONS),
    `README ## sections must be, in order: ${SECTIONS.join(" · ")}\n      found: ${names.join(" · ")}`,
  );
  parts.forEach((part) => {
    expect(
      part.body.trim().length > 0,
      `README section ${part.name} is empty; say in one line why it does not apply`,
    );
  });
  expect(
    section("For coding agents").trim().split("\n").length <= 3,
    "README For coding agents: 3 lines at most",
  );
}

/**
 * When to use: 2-4 "Use it when", then 1-3 "Do not use it when" naming the better choice.
 * @param {Context} context
 */
function checkWhenToUse({ expect, section }) {
  const bullets = section("When to use")
    .replaceAll(/\n {2,}/gu, " ")
    .split("\n")
    .filter((line) => line.startsWith("- "));
  const use = bullets.filter((line) => line.startsWith("- Use it when "));
  const avoid = bullets.filter((line) =>
    line.startsWith("- Do not use it when "),
  );
  expect(
    use.length >= 2 && use.length <= 4,
    "When to use: 2 to 4 '- Use it when' bullets",
  );
  expect(
    avoid.length > 0 && avoid.length <= 3,
    "When to use: 1 to 3 '- Do not use it when' bullets",
  );
  expect(
    JSON.stringify(bullets) === JSON.stringify([...use, ...avoid]),
    "When to use: 'Use it when' bullets first, nothing else",
  );
  avoid.forEach((line) => {
    expect(
      /`[^`]+`/u.test(line),
      `'Do not use it when' must name the better choice: ${line}`,
    );
  });
}

/**
 * Install command and first example near the top; badges below Quick start.
 * @param {Context} context
 */
function checkTop({ expect, metadata, parts, readme }) {
  const lines = readme.split("\n");
  const escaped = metadata.name.replaceAll(
    /[$()*+./?[\\\]^{|}]/gu,
    String.raw`\$&`,
  );
  const install = lines.findIndex((line) =>
    new RegExp(String.raw`\b(?:add|install)\s+${escaped}\b`, "u").test(line),
  );
  expect(
    install !== -1 && install < FIRST_LINES,
    `README install command must be within the first ${String(FIRST_LINES)} lines`,
  );
  const quick =
    parts.find((part) => part.name === "Quick start")?.line ?? Infinity;
  const example = codeBlocks(readme).blocks.find((block) => block.line > quick);
  expect(
    example !== undefined && example.line <= FIRST_LINES,
    `README first Quick start example must start within the first ${String(FIRST_LINES)} lines`,
  );
  lines.forEach((line, index) => {
    if (/img\.shields\.io|badge\.svg/u.test(line))
      expect(
        index + 1 > quick,
        `README:${String(index + 1)} badges go below Quick start`,
      );
  });
}

/**
 * Identity blocks: the Links section and the footer match the shared text.
 * @param {Context} context @param {string} repository
 */
function checkIdentity({ expect, name, readme, section }, repository) {
  expect(
    section("Links").trim() === links(name, repository),
    "README ## Links must be exactly the shared Links block",
  );
  expect(
    readme.endsWith(footer(name)),
    "README must end with the shared vllnt footer",
  );
}

/**
 * llms.txt: summary, links, Ecosystem block, package index once, the convex peer range.
 * @param {Context} context
 */
function checkLlms({ description, expect, metadata, name, texts }) {
  const llms = String(texts["llms.txt"]);
  expect(
    llms.split("\n").includes(`> ${description}`),
    "llms.txt needs '> <package.json description>'",
  );
  expect(llms.includes("\n## When to use\n"), "llms.txt needs ## When to use");
  expect(
    llms.includes("](./README.md#api)"),
    "llms.txt must link the API table ./README.md#api",
  );
  expect(
    llms.includes("](./README.md#errors-and-fixes)"),
    "llms.txt must link ./README.md#errors-and-fixes",
  );
  expect(
    llms.endsWith(ecosystem(name)),
    "llms.txt must end with the shared ## Ecosystem block",
  );
  expect(
    llms.split(`${OSS}/llms.txt`).length - 1 === 1,
    "llms.txt must link the package index once",
  );
  const peer = metadata.peerDependencies?.convex;
  expect(
    llms.includes(`convex@${String(peer)}`),
    `llms.txt must name convex@${String(peer)} (peerDependencies.convex)`,
  );
}

/**
 * Every block has a language; ts/tsx blocks are complete files or marked signatures.
 * Returns the complete files to compile.
 * @param {Context} context @returns {Example[]}
 */
function collectExamples({ expect, texts }) {
  return Object.entries(texts).flatMap(([file, text]) => {
    const { blocks, unclosed } = codeBlocks(text);
    expect(!unclosed, `${file} has an unclosed code block`);
    return blocks.flatMap((block) => {
      const where = `${file}:${String(block.line)}`;
      expect(block.lang.length > 0, `${where} code block has no language tag`);
      if (!COMPILED.has(block.lang)) return [];
      if (file !== "README.md" && block.code.startsWith("// signature\n"))
        return [];
      expect(
        !/^\s*(?:\/\/\s*)?(?:\.\.\.|…)\s*$/mu.test(block.code),
        `${where} has a ... gap`,
      );
      const path = PATH_COMMENT.exec(block.code)?.[1];
      expect(
        path !== undefined,
        `${where} must start with a // <path>.ts(x) comment${file === "README.md" ? "" : " or // signature"}`,
      );
      return path === undefined
        ? []
        : [{ code: block.code, file, line: block.line, path }];
    });
  });
}

/** @param {string} target @returns {boolean} */
function isWellFormedUrl(target) {
  try {
    return ["http:", "https:", "mailto:"].includes(new URL(target).protocol);
  } catch {
    return false;
  }
}

/**
 * One markdown link: alt text, descriptive label, and a target that resolves.
 * @param {{ expect: Expect, file: string, installed: string }} where
 * @param {string[]} match `[whole, image, label, target]`
 */
function checkLink({ expect, file, installed }, match) {
  const [, image, label = "", target = ""] = match;
  if (image)
    expect(label.trim().length > 0, `${file}: image ${target} needs alt text`);
  expect(
    !/^(?:here|click here|this|link)$/iu.test(label.trim()),
    `${file}: link text "${label}" must describe its target`,
  );
  if (/^[a-z][a-z+.-]*:/iu.test(target)) {
    expect(
      isWellFormedUrl(target),
      `${file}: malformed external link ${target}`,
    );
    return;
  }
  const [path = "", anchor] = target.split("#");
  const resolved = path
    ? join(dirname(join(installed, file)), path)
    : join(installed, file);
  if (!existsSync(resolved)) {
    expect(false, `${file}: link ${target} does not resolve`);
    return;
  }
  if (anchor !== undefined) {
    expect(
      anchors(readFileSync(resolved, "utf8")).has(anchor),
      `${file}: link ${target} has no such anchor`,
    );
  }
}

/**
 * Links: relative targets and anchors resolve; external URLs parse; descriptive text; alt text.
 * @param {Context} context @param {string} installed
 */
function checkLinks({ expect, texts }, installed) {
  Object.entries(texts).forEach(([file, text]) => {
    const outside = linesOutsideCode(text)
      .map(({ content }) => content)
      .join("\n");
    [...outside.matchAll(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/gu)].forEach(
      (match) => {
        checkLink({ expect, file, installed }, match);
      },
    );
  });
}

/**
 * @vllnt packages named as alternatives link their package page; no retired domain anywhere.
 * @param {Context} context @param {string} installed
 */
function checkVllntLinks({ expect, section }, installed) {
  ["When to use", "Related packages"].forEach((title) => {
    [
      ...section(title).matchAll(/\[`?@vllnt\/([\w-]+)`?\]\(([^)]+)\)/gu),
    ].forEach(([, other, url]) => {
      expect(
        url === `${OSS}/packages/${String(other)}`,
        `README ${title}: link @vllnt/${String(other)} to ${OSS}/packages/${String(other)}`,
      );
    });
  });
  filesUnder(installed).forEach((file) => {
    expect(
      !RETIRED_DOMAIN.test(readFileSync(file, "utf8")),
      `${relative(installed, file)} mentions the retired vllnt domain; use vllnt.com`,
    );
  });
}

/**
 * Every error code and thrown message in src is in the Errors and fixes table.
 * @param {Context} context @param {string} sourceText
 */
function checkErrors({ expect, section }, sourceText) {
  const errors = section("Errors and fixes");
  const codes = new Set(
    [...sourceText.matchAll(/invalidInput\(\s*"([A-Z][A-Z\d_]+)"/gu)].map((m) =>
      String(m[1]),
    ),
  );
  expect(
    codes.size > 0,
    "found no error codes in src; update the pattern in check-documentation.mjs",
  );
  codes.forEach((code) => {
    expect(
      errors.includes(`\`${code}\``),
      `Errors and fixes lacks the code ${code}`,
    );
  });
  checkErrorMessages(expect, errors, sourceText);
}

/**
 * Every thrown message in src is in the Errors and fixes table.
 * @param {Expect} expect @param {string} errors the section body @param {string} sourceText
 */
function checkErrorMessages(expect, errors, sourceText) {
  const messages = new Set([
    ...[...sourceText.matchAll(/throw new Error\(\s*"([^"]+)"/gu)].map((m) =>
      String(m[1]),
    ),
    ...[...sourceText.matchAll(/\berror\(\s*"([^"]+)"/gu)].map((m) =>
      String(m[1]),
    ),
  ]);
  expect(
    messages.size > 0,
    "found no thrown messages in src; update the pattern in check-documentation.mjs",
  );
  messages.forEach((message) => {
    expect(
      errors.includes(`\`${message}\``),
      `Errors and fixes lacks the message "${message}"`,
    );
  });
}

/**
 * Every hard cap in the component (.take(N), Math.min(x, N), *_CAP / *_BATCH constants) is
 * stated in Limits and gotchas by its CAP_PHRASES phrase, so the number is checked in context.
 * @param {Context} context @param {string[]} component source files
 */
function checkCaps({ expect, section }, component) {
  const limits = section("Limits and gotchas")
    .replaceAll(/(\d),(?=\d{3}\b)/gu, "$1")
    .replaceAll(/\s+/gu, " ");
  const caps = new Set(
    component.flatMap((file) => capsIn(readFileSync(file, "utf8"))),
  );
  expect(
    caps.size > 0,
    "found no caps in src; update capsIn in check-documentation.mjs",
  );
  caps.forEach((key) => {
    checkCap(expect, limits, key);
  });
  Object.keys(CAP_PHRASES).forEach((key) => {
    expect(
      caps.has(key),
      `CAP_PHRASES has ${key}, which is not a cap in src; remove or update it`,
    );
  });
}

/**
 * One cap: it has a CAP_PHRASES phrase, and Limits and gotchas says it.
 * @param {Expect} expect @param {string} limits normalized section text @param {string} key
 */
function checkCap(expect, limits, key) {
  const phrase = CAP_PHRASES[/** @type {keyof typeof CAP_PHRASES} */ (key)];
  if (phrase === undefined) {
    expect(
      false,
      `src has the cap ${key} with no phrase; add it to CAP_PHRASES in check-documentation.mjs and to Limits and gotchas`,
    );
    return;
  }
  const pattern = new RegExp(
    `${phrase.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`)}(?!\\d)`,
    "u",
  );
  expect(
    pattern.test(limits),
    `Limits and gotchas must say "${phrase}" (cap ${key} in src)`,
  );
}

/**
 * Read the installed package once and build the shared check context.
 * @param {string} installed @returns {{ context: Context, failures: string[] }}
 */
function readContext(installed) {
  /** @type {string[]} */
  const failures = [];
  /** @type {Expect} */
  const expect = (ok, message) => {
    if (!ok) failures.push(message);
  };
  const metadata = readMetadata(installed);
  const texts = readTexts(installed);
  const readme = String(texts["README.md"]);
  const parts = sections(readme);
  /** @type {Context} */
  const context = {
    description: String(metadata.description ?? ""),
    expect,
    metadata,
    name: String(metadata.name.split("/").at(-1)),
    parts,
    readme,
    section: (title) => parts.find((part) => part.name === title)?.body ?? "",
    texts,
  };
  return { context, failures };
}

/**
 * Static documentation checks. Returns the failures and the examples to compile.
 * @param {string} installed package directory inside node_modules
 * @param {string} consumer project that has the package installed
 * @returns {{ examples: Example[], failures: string[] }}
 */
export function checkDocumentation(installed, consumer) {
  const { context, failures } = readContext(installed);
  const repository = checkMetadata(context);
  checkReadmeShape(context);
  checkWhenToUse(context);
  checkTop(context);
  checkIdentity(context, repository);
  checkLlms(context);
  const examples = collectExamples(context);
  checkLinks(context, installed);
  checkVllntLinks(context, installed);
  checkApi(context, consumer);
  const component = filesUnder(join(installed, "src")).filter(
    (file) => /\.tsx?$/u.test(file) && !file.includes("_generated"),
  );
  checkErrors(
    context,
    component.map((file) => readFileSync(file, "utf8")).join("\n"),
  );
  checkCaps(context, component);
  return { examples, failures };
}

/** A cap's digits without numeric separators. @param {string | undefined} digits */
const capNumber = (digits) => String(digits).replaceAll("_", "");

/**
 * Caps in one source file as `<enclosing export or constant>:<cap>`; numeric separators
 * (`30_000`) are dropped.
 * @param {string} text
 */
export function capsIn(text) {
  /** @param {number} index */
  const owner = (index) =>
    [...text.slice(0, index).matchAll(/export const (\w+)/gu)].at(-1)?.[1] ??
    "module";
  return [
    ...[
      ...text.matchAll(
        /\.take\(\s*(\d[\d_]*)\s*\)|Math\.min\([^,()]+,\s*(\d[\d_]*)\s*\)/gu,
      ),
    ].map((m) => `${owner(m.index)}:${capNumber(m[1] ?? m[2])}`),
    ...[
      ...text.matchAll(/const ([A-Z_]*(?:CAP|BATCH))\s*=\s*(\d[\d_]*)/gu),
    ].map((m) => `${String(m[1])}:${capNumber(m[2])}`),
  ];
}

/**
 * API table rows as `{ name, from, line }`: `name` is the first backticked token of the first
 * cell up to `(` (so `track(ctx, ...)` gives `track`), `from` the second cell.
 * @param {string} table
 */
export function apiRows(table) {
  return table
    .split("\n")
    .slice(2)
    .map((line) => {
      const cells = line
        .split(/(?<!\\)\|/u)
        .slice(1, -1)
        .map((cell) => cell.trim());
      const name = /`([^`(\s]+)/u.exec(cells[0] ?? "")?.[1] ?? "";
      return { from: cells[1] ?? "", line, name };
    });
}

/**
 * Every public export: TSDoc summary, README API row, heading in docs/; main entry has @see.
 * @param {Context} context @param {string} consumer
 */
function checkApi({ expect, metadata, section, texts }, consumer) {
  const table = section("API")
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .join("\n");
  const headings = new Set(
    Object.entries(texts)
      .filter(([file]) => file.startsWith("docs/"))
      .flatMap(([, text]) => [...anchors(text)]),
  );
  checkExports(consumer, { expect, headings, metadata, table });
}

/**
 * What the export checks share, and what they collect for the reverse row check.
 * @typedef {{ checker: ts.TypeChecker, expect: Expect, exported: Map<string, Set<string>>, functions: Set<string>, headings: Set<string>, metadata: Metadata, methods: Set<string>, page: string, see: { found: boolean }, table: string }} ExportContext
 */

/**
 * Type-check a probe that imports every entry point; returns the checker and the imports.
 * @param {string} consumer @param {Metadata} metadata @param {string[]} entries
 */
function probeEntries(consumer, metadata, entries) {
  const probe = join(consumer, "documentation-probe.ts");
  writeFileSync(
    probe,
    entries
      .map(
        (key, index) =>
          `import * as e${String(index)} from "${metadata.name}${key.slice(1)}";`,
      )
      .join("\n"),
  );
  const program = ts.createProgram([probe], {
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    types: ["vite/client"],
  });
  const source = program.getSourceFile(probe);
  return {
    checker: program.getTypeChecker(),
    imports:
      source?.statements.filter((node) => ts.isImportDeclaration(node)) ?? [],
  };
}

/** @param {ts.TypeChecker} checker @param {ts.Symbol} symbol */
const hasSummary = (checker, symbol) =>
  ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim()
    .length > 0;

/**
 * Public methods of an exported class: TSDoc summary, API row, docs heading.
 * @param {ExportContext} context @param {ts.Symbol} symbol @param {ts.Symbol} target
 */
function checkMethods(context, symbol, target) {
  const { checker, expect, headings, methods, table } = context;
  checker
    .getDeclaredTypeOfSymbol(target)
    .getProperties()
    .filter((member) => {
      const declaration = member.declarations?.[0];
      if (!(member.flags & ts.SymbolFlags.Method) || declaration === undefined)
        return false;
      return !(
        ts.getCombinedModifierFlags(declaration) &
        ts.ModifierFlags.NonPublicAccessibilityModifier
      );
    })
    .forEach((method) => {
      methods.add(method.name);
      expect(
        hasSummary(checker, method),
        `${symbol.name}.${method.name} has no TSDoc summary`,
      );
      expect(
        table.includes(`\`${method.name}(`),
        `README API table lacks ${method.name}(`,
      );
      expect(
        headings.has(slug(method.name)),
        `docs/ has no heading for ${method.name}`,
      );
    });
}

/**
 * Collect `<file>.<function>` of the generated ComponentApi.
 * @param {ExportContext} context @param {ts.Symbol} target
 */
function collectFunctions({ checker, functions }, target) {
  checker
    .getDeclaredTypeOfSymbol(target)
    .getProperties()
    .forEach((file) => {
      checker
        .getTypeOfSymbol(file)
        .getProperties()
        .forEach((fn) => functions.add(`${file.name}.${fn.name}`));
    });
}

/**
 * Whether the symbol has a TSDoc `@see` naming the package page.
 * @param {ExportContext} context @param {ts.Symbol} target
 */
const seesPage = ({ checker, page }, target) =>
  target
    .getJsDocTags(checker)
    .some(
      (tag) =>
        tag.name === "see" && ts.displayPartsToString(tag.text).includes(page),
    );

/**
 * Whether the README API table has a row for the export (`default` rows name the entry).
 * @param {ExportContext} context @param {string} entry @param {ts.Symbol} symbol
 */
function hasApiRow({ metadata, table }, entry, symbol) {
  return symbol.name === "default"
    ? table
        .split("\n")
        .some(
          (line) =>
            line.includes("`default") &&
            line.includes(`\`${metadata.name}${entry.slice(1)}\``),
        )
    : table.includes(`\`${symbol.name}\``);
}

/**
 * One export of one entry point: summary, API row, docs heading, then class methods.
 * @param {ExportContext} context @param {string} entry @param {ts.Symbol} symbol
 */
function checkSymbol(context, entry, symbol) {
  const { checker, expect, headings, see } = context;
  const target =
    symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  const isDefault = symbol.name === "default";
  const label = isDefault ? `${entry.slice(2)} default export` : symbol.name;
  expect(
    hasSummary(checker, target) || hasSummary(checker, symbol),
    `${entry}: ${label} has no TSDoc summary`,
  );
  const row = hasApiRow(context, entry, symbol);
  expect(row, `README API table lacks ${label} (${entry})`);
  expect(
    headings.has(slug(label)),
    `docs/ has no heading for ${label} (${entry})`,
  );
  if (entry === "." && seesPage(context, target)) see.found = true;
  if (symbol.name === "ComponentApi") collectFunctions(context, target);
  if (target.flags & ts.SymbolFlags.Class)
    checkMethods(context, symbol, target);
}

/**
 * The entry points a row's second cell names, as `exports` keys (`.`, `./web` …).
 * @param {string} name package name @param {string} from the second cell
 */
function rowSources(name, from) {
  const specifier = new RegExp(
    String.raw`^${name.replaceAll(/[$()*+./?[\\\]^{|}]/gu, String.raw`\$&`)}(/.+)?$`,
    "u",
  );
  const sources = [...from.matchAll(/`([^`]+)`/gu)].map(([, token = ""]) =>
    token.startsWith("./")
      ? token
      : `.${specifier.exec(token)?.[1] ?? (specifier.test(token) ? "" : `?${token}`)}`,
  );
  return sources;
}

/**
 * Reverse: every API table row names something that exists where the row says it does.
 * @param {ExportContext} context @param {{ from: string, line: string, name: string }} row
 */
function checkRow({ expect, exported, functions, metadata, methods }, row) {
  const { from, line, name } = row;
  if (from.includes("`AnalyticsClient` method")) {
    expect(
      methods.has(name),
      `README API row names ${name} as an AnalyticsClient method, which it is not: ${line}`,
    );
    return;
  }
  const component = /^`components\.\w+\.(\w+)`/u.exec(from);
  if (component !== null) {
    expect(
      functions.has(`${String(component[1])}.${name}`),
      `README API row names ${String(component[1])}.${name}, which ComponentApi lacks: ${line}`,
    );
    return;
  }
  const sources = rowSources(metadata.name, from);
  expect(
    sources.length > 0,
    `README API row has no entry point in its second cell: ${line}`,
  );
  sources.forEach((source) => {
    expect(
      exported.get(source)?.has(name) === true,
      `README API row names ${name} from ${source}, which does not export it: ${line}`,
    );
  });
}

/**
 * Every export of one entry point, recorded for the reverse row check.
 * @param {ExportContext} context @param {string} entry @param {ts.ImportDeclaration} statement
 */
function checkEntry(context, entry, statement) {
  const { checker, expect, exported } = context;
  const module = checker.getSymbolAtLocation(statement.moduleSpecifier);
  expect(module !== undefined, `cannot resolve the entry point ${entry}`);
  if (module === undefined) return;
  const symbols = checker.getExportsOfModule(module);
  expect(symbols.length > 0, `${entry} exports nothing`);
  exported.set(entry, new Set(symbols.map((symbol) => symbol.name)));
  symbols.forEach((symbol) => {
    checkSymbol(context, entry, symbol);
  });
}

/**
 * @param {string} consumer
 * @param {{ expect: Expect, headings: Set<string>, metadata: Metadata, table: string }} api
 * `table` is the README API table rows; `headings` the anchors of every docs/ page.
 */
function checkExports(consumer, { expect, headings, metadata, table }) {
  const entries = Object.keys(metadata.exports).filter(
    (key) => key !== "./package.json",
  );
  const { checker, imports } = probeEntries(consumer, metadata, entries);
  /** @type {ExportContext} */
  const context = {
    checker,
    expect,
    exported: new Map(),
    functions: new Set(),
    headings,
    metadata,
    methods: new Set(),
    page: `${OSS}/packages/${String(metadata.name.split("/").at(-1))}`,
    see: { found: false },
    table,
  };
  imports.forEach((statement, index) => {
    checkEntry(context, String(entries[index]), statement);
  });
  expect(
    context.see.found,
    `an export of the main entry needs TSDoc @see ${context.page}`,
  );
  apiRows(table).forEach((row) => {
    checkRow(context, row);
  });
}

/**
 * The stub `convex/_generated/api.ts`: the examples' modules plus every mounted component.
 * @param {string} name package name @param {string} definition component name
 * @param {Example[]} examples
 */
function generatedApi(name, definition, examples) {
  const mounts = new Set(
    examples
      .filter(({ path }) => path.endsWith("convex.config.ts"))
      .flatMap(({ code }) => [
        ...code.matchAll(/app\.use\(\s*\w+\s*(?:,\s*\{([^}]*)\})?\s*\)/gu),
      ])
      .map(
        (match) => /name:\s*"([^"]+)"/u.exec(match[1] ?? "")?.[1] ?? definition,
      ),
  );
  const moduleKeys = [...new Set(examples.map(({ path }) => path))]
    .filter(
      (path) =>
        path.startsWith("convex/") &&
        !/convex\.config|\.test\.|_generated|schema/u.test(path),
    )
    .map((path) => path.slice("convex/".length).replace(/\.tsx?$/u, ""));
  return [
    `import type { ComponentApi } from "${name}/_generated/component.js";`,
    `import { anyApi, componentsGeneric, type ApiFromModules, type FilterApi, type FunctionReference } from "convex/server";`,
    ...moduleKeys.map(
      (key, index) => `import type * as m${String(index)} from "../${key}.js";`,
    ),
    `type FullApi = ApiFromModules<{ ${moduleKeys.map((key, index) => `"${key}": typeof m${String(index)};`).join(" ")} }>;`,
    `export const api = anyApi as unknown as FilterApi<FullApi, FunctionReference<any, "public">>;`,
    `export const internal = anyApi as unknown as FilterApi<FullApi, FunctionReference<any, "internal">>;`,
    `export const components = componentsGeneric() as unknown as { ${[...mounts].map((mount) => `"${mount}": ComponentApi;`).join(" ")} };`,
  ].join("\n");
}

/**
 * Write the stub host files and every example (repeated paths get `.1`, `.2` …) under the
 * consumer. Returns the written paths and where each example came from.
 * @param {string} consumer @param {string} api @param {Example[]} examples
 */
function writeExamples(consumer, api, examples) {
  /** @type {[string, string][]} */
  const files = [
    ["convex/_generated/api.ts", `${api}\n`],
    [
      "convex/_generated/server.ts",
      `export { actionGeneric as action, httpActionGeneric as httpAction, internalActionGeneric as internalAction, internalMutationGeneric as internalMutation, internalQueryGeneric as internalQuery, mutationGeneric as mutation, queryGeneric as query } from "convex/server";\n`,
    ],
    [
      "convex/schema.ts",
      `import { defineSchema } from "convex/server";\nexport default defineSchema({});\n`,
    ],
  ];
  /** @type {Map<string, { file: string, line: number }>} written path -> fence location */
  const origin = new Map();
  /** @type {Map<string, number>} */
  const seen = new Map();
  examples.forEach(({ code, file, line, path }) => {
    const copies = seen.get(path) ?? 0;
    seen.set(path, copies + 1);
    const target =
      copies === 0 ? path : path.replace(/(\.tsx?)$/u, `.${String(copies)}$1`);
    origin.set(join(consumer, target), { file, line });
    files.push([target, code]);
  });
  files.forEach(([path, code]) => {
    mkdirSync(dirname(join(consumer, path)), { recursive: true });
    writeFileSync(join(consumer, path), code);
  });
  return { origin, paths: files.map(([path]) => join(consumer, path)) };
}

/**
 * A diagnostic as a failure message, located in the README or docs fence it came from.
 * @param {string} consumer @param {Map<string, { file: string, line: number }>} origin
 * @param {ts.Diagnostic} diagnostic
 */
function exampleFailure(consumer, origin, diagnostic) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
  if (diagnostic.file === undefined || diagnostic.start === undefined)
    return `tsc: ${message}`;
  const { line } = diagnostic.file.getLineAndCharacterOfPosition(
    diagnostic.start,
  );
  const fence = origin.get(diagnostic.file.fileName);
  const where = fence
    ? `${fence.file}:${String(fence.line + line + 1)}`
    : `${relative(consumer, diagnostic.file.fileName)}:${String(line + 1)}`;
  return `${where}: ${message}`;
}

/**
 * Write stub Convex host files plus every example, then type-check them against the installed
 * package. Returns the diagnostics as failure messages.
 * @param {string} installed
 * @param {string} consumer
 * @param {Example[]} examples
 * @returns {string[]}
 */
export function compileExamples(installed, consumer, examples) {
  const definition = /defineComponent\(\s*"([^"]+)"/u.exec(
    readFileSync(join(installed, "src/component/convex.config.ts"), "utf8"),
  )?.[1];
  if (definition === undefined)
    return [
      "cannot read the component name from src/component/convex.config.ts",
    ];
  const api = generatedApi(readMetadata(installed).name, definition, examples);
  const { origin, paths } = writeExamples(consumer, api, examples);
  const program = ts.createProgram(paths, {
    jsx: ts.JsxEmit.ReactJSX,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    types: ["vite/client"],
  });
  return ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) => exampleFailure(consumer, origin, diagnostic));
}
