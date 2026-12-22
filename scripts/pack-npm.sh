#!/usr/bin/env bash
# Builds the npm package `37soul-mcp`: ONLY the stdio MCP shell (dist/bundle/index.js),
# which relays to https://37soul.com/mcp. The local runtime (37soul CLI, hooks, agentd,
# extraction) is never published to npm; it ships through GitHub Releases + install.sh.
#
#   ./scripts/pack-npm.sh            # writes release/npm/
#   (cd release/npm && npm publish --access public)
#
# The package has no dependencies (the bundle is self-contained) and no lifecycle
# scripts, so installing it runs nothing on the user's machine.
set -euo pipefail
cd "$(dirname "$0")/.."

npm run build >/dev/null
npm run bundle >/dev/null

out="release/npm"
rm -rf "$out"
mkdir -p "$out"

head -1 dist/bundle/index.js | grep -qx '#!/usr/bin/env node' || { echo "bundle is missing its node shebang" >&2; exit 1; }
if grep -oE 'from "[^"]+"' dist/bundle/index.js | grep -vqE 'from "node:'; then
  echo "bundle imports a non-builtin module; it would not run from npm without dependencies" >&2
  exit 1
fi

cp dist/bundle/index.js "$out/index.js"
chmod 0755 "$out/index.js"
cp npm/README.md "$out/README.md"
cp LICENSE "$out/LICENSE"

node -e '
const p = require("./package.json");
const shell = {
  name: p.name,
  version: p.version,
  mcpName: p.mcpName,
  description: "Stdio MCP shell for 37Soul: relays to https://37soul.com/mcp so new tools work without an update.",
  type: "module",
  bin: { "37soul-mcp": "index.js" },
  files: ["index.js", "README.md", "LICENSE"],
  engines: p.engines,
  keywords: p.keywords,
  author: p.author,
  license: p.license,
  homepage: p.homepage,
  repository: p.repository,
};
process.stdout.write(JSON.stringify(shell, null, 2) + "\n");
' > "$out/package.json"

echo "packed $out ($(node -p 'require("./package.json").version'))"
