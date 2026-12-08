// Root `preinstall`: refuse an install that another package manager started. Same rule as
// `only-allow pnpm`, without downloading it from npm on every install: the package manager
// that runs a lifecycle script sets npm_config_user_agent ("pnpm/10.34.8 npm/? node/..."),
// and with no user agent set (the script run by hand) nothing is checked.
import console from "node:console";
import process from "node:process";

const agent = process.env.npm_config_user_agent ?? "";
const used = agent.split(" ")[0]?.split("/")[0] ?? "";
if (agent !== "" && used !== "pnpm") {
  console.error(
    `This repository installs with pnpm (see packageManager in package.json), not ${used || agent}.\n` +
      "Run: corepack enable && pnpm install",
  );
  process.exitCode = 1;
}
