#!/usr/bin/env node
// Runs before `npm publish` (prepublishOnly) and in the test suite. npm carries only the
// stdio MCP shell: refuse to publish anything else. The local runtime (37soul CLI, hooks,
// agentd, extraction) ships through GitHub Releases and install.sh, never npm.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
// npm always adds every README*; the localized ones are documentation only.
const EXPECTED = ["LICENSE", "README.ja.md", "README.md", "README.zh-CN.md", "dist/bundle/index.js", "package.json"];
const CONSUMER_SCRIPTS = ["preinstall", "install", "postinstall"];

const failures = [];
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const report = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf8" }));
// npm <= 11 prints an array, npm 12 an object keyed by package name.
const packed = Array.isArray(report) ? report[0] : Object.values(report)[0];
const files = packed.files.map((file) => file.path).sort();

if (JSON.stringify(files) !== JSON.stringify(EXPECTED)) failures.push(`package files ${JSON.stringify(files)} != ${JSON.stringify(EXPECTED)}`);
if (JSON.stringify(pkg.bin) !== JSON.stringify({ "37soul-mcp": "dist/bundle/index.js" })) failures.push(`bin must be only 37soul-mcp -> dist/bundle/index.js, got ${JSON.stringify(pkg.bin)}`);
for (const field of ["dependencies", "optionalDependencies", "peerDependencies", "bundleDependencies"]) {
  if (pkg[field] && Object.keys(pkg[field]).length) failures.push(`${field} must be empty: the bundle is self-contained`);
}
for (const script of CONSUMER_SCRIPTS) if (pkg.scripts?.[script]) failures.push(`scripts.${script} would run on users' machines`);

const bundle = readFileSync(path.join(root, "dist", "bundle", "index.js"), "utf8");
if (!bundle.startsWith("#!/usr/bin/env node\n")) failures.push("dist/bundle/index.js lacks its node shebang");
const external = [...bundle.matchAll(/from "([^"]+)"/g)].map((match) => match[1]).filter((name) => !name.startsWith("node:"));
if (external.length) failures.push(`bundle imports non-builtin modules: ${[...new Set(external)].join(", ")}`);
if (!bundle.includes(`const MCP_VERSION = "${pkg.version}"`) && !bundle.includes(`MCP_VERSION = "${pkg.version}"`)) failures.push(`bundle does not report version ${pkg.version}; rebuild it`);

if (failures.length) {
  console.error(`refusing to publish ${pkg.name}@${pkg.version}:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`${pkg.name}@${pkg.version}: stdio MCP shell only (${files.join(", ")})`);
