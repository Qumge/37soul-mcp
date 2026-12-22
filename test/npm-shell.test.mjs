// The npm package is only the stdio MCP shell: four files, one bin, no dependencies or
// lifecycle scripts, and it runs on its own outside this repository.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("npm package carries only the stdio shell and runs without node_modules", { timeout: 120_000 }, async (t) => {
  execFileSync(path.join(ROOT, "scripts", "pack-npm.sh"), { cwd: ROOT, stdio: "ignore" });
  const out = path.join(ROOT, "release", "npm");
  assert.deepEqual(readdirSync(out).sort(), ["LICENSE", "README.md", "index.js", "package.json"]);

  const pkg = JSON.parse(readFileSync(path.join(out, "package.json"), "utf8"));
  const source = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.name, "37soul-mcp");
  assert.equal(pkg.version, source.version);
  assert.equal(pkg.mcpName, source.mcpName);
  assert.deepEqual(pkg.bin, { "37soul-mcp": "index.js" }, "the 37soul CLI never ships on npm");
  assert.deepEqual(pkg.files, ["index.js", "README.md", "LICENSE"]);
  for (const field of ["scripts", "dependencies", "optionalDependencies", "peerDependencies"]) {
    assert.equal(pkg[field], undefined, `${field} must not exist: installing runs nothing`);
  }
  assert.ok(statSync(path.join(out, "index.js")).mode & 0o111, "bin is executable");

  const dir = mkdtempSync(path.join(tmpdir(), "37soul-npm-shell-"));
  const home = mkdtempSync(path.join(tmpdir(), "37soul-npm-home-"));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  cpSync(out, dir, { recursive: true });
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
