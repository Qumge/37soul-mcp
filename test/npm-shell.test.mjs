// `npm publish` at the root ships only the stdio MCP shell: one bin, no dependencies or
// install scripts, and the bundle runs on its own outside this repository.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("root npm publish carries only the stdio shell, and it runs without node_modules", { timeout: 120_000 }, async (t) => {
  // The same guard runs as prepublishOnly, so `npm publish` at the root refuses anything else.
  execFileSync(process.execPath, [path.join(ROOT, "scripts", "check-npm-shell.mjs")], { cwd: ROOT, stdio: "pipe" });
  const source = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.deepEqual(source.bin, { "37soul-mcp": "dist/bundle/index.js" }, "the 37soul CLI never ships on npm");
  assert.equal(source.scripts.prepublishOnly, "node scripts/check-npm-shell.mjs");
  assert.equal(source.dependencies, undefined, "the bundle is self-contained");

  const dir = mkdtempSync(path.join(tmpdir(), "37soul-npm-shell-"));
  const home = mkdtempSync(path.join(tmpdir(), "37soul-npm-home-"));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  cpSync(path.join(ROOT, "dist", "bundle", "index.js"), path.join(dir, "index.js"));
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
  const client = new Client({ name: "npm-shell", version: "1" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(dir, "index.js")],
    cwd: dir,
    // No token: the shell answers from its bundled tools without any network request.
    env: { PATH: process.env.PATH, HOME: home, SOUL37_HOME: home, SOUL37_BASE_URL: "http://127.0.0.1:9" },
    stderr: "ignore",
  }));
  t.after(() => client.close());
  assert.equal(client.getServerVersion()?.version, source.version);
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  for (const name of ["whoami", "list_hosts", "story_say", "creator_validate"]) assert.ok(names.includes(name), name);
});
