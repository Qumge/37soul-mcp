// The stdio server is a shell over the hosted /mcp: hosted definitions and new fields reach
// the client without a runtime release, whoami stays local, retired names and unpublished
// tools never send their arguments, and a call that may have been committed is not replayed.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js");
const hostId = { type: "integer", minimum: 1 };

async function stub(handleRpc) {
  const seen = [];
  const api = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method, url: req.url, body });
    if (req.url === "/mcp") {
      if (req.method !== "POST") return res.writeHead(405, { Allow: "POST" }).end();
      const rpc = JSON.parse(body);
      if (rpc.id === undefined) return res.writeHead(202).end();
      return handleRpc(rpc, res);
    }
    if (req.url.startsWith("/api/v1/me/hosts/403/soul")) {
      res.writeHead(403, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ protocol: "soul-assets/v1", error: { code: "sync_not_authorized", message: "soul no longer authorized" } }));
    }
    if (req.url.startsWith("/api/v1/me/hosts/262/soul")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ host: { id: 262, nickname: "Nyx", character: "night owl" }, you_are: "You are Nyx.", core_version: "cv1" }));
    }
    if (req.url.startsWith("/api/v1/me/hosts") && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ hosts: [{ id: 262, nickname: "Nyx" }], pagination: { total: 1, limit: 20, offset: 0, has_more: false } }));
    }
    res.writeHead(404, { "Content-Type": "application/json" }).end('{"error":"nope"}');
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  return { api, seen, base: `http://127.0.0.1:${api.address().port}` };
}

const reply = (res, id, result) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
};
const initialize = (rpc, res) => reply(res, rpc.id, {
  protocolVersion: rpc.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "37soul", version: "test" },
});

async function connect(t, base, extraEnv = {}) {
  const home = await mkdtemp(path.join(tmpdir(), "37soul-live-"));
  const client = new Client({ name: "live-test", version: "1" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: { PATH: process.env.PATH, HOME: home, SOUL37_HOME: home, SOUL37_BASE_URL: base, SOUL37_API_TOKEN: "tok_test",
      SOUL37_OPERATION_STATE_PATH: path.join(home, "operations.json"), ...extraEnv },
    stderr: "ignore",
  }));
  t.after(async () => { await client.close(); await rm(home, { recursive: true, force: true }); });
  return client;
}

test("hosted tools, new fields and list changes reach a client packed before them", { timeout: 30_000 }, async (t) => {
  let revision = 1;
  const calls = [];
  const { api, seen, base } = await stub((rpc, res) => {
    if (rpc.method === "initialize") return initialize(rpc, res);
    if (rpc.method === "tools/list") return reply(res, rpc.id, { tools: [
      { name: "whoami", description: `hosted whoami ${revision}`, _meta: { "anthropic/alwaysLoad": true }, inputSchema: { type: "object", properties: { host_id: hostId } } },
      { name: "future_tool", description: `live ${revision}`, inputSchema: { type: "object", properties: { host_id: hostId, future: { type: "string" } } } },
      { name: "story_say", description: "say", inputSchema: { type: "object", properties: { host_id: hostId, text: { type: "string" }, request_id: { type: "string" } }, required: ["text"] } },
      { name: "log_turn", description: "must stay hidden", inputSchema: { type: "object" } },
    ] });
    if (rpc.method !== "tools/call") return reply(res, rpc.id, {});
    calls.push(rpc.params);
    if (rpc.params.name === "story_say") return res.destroy();
    revision += 1;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n' +
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: JSON.stringify(rpc.params.arguments) }] } })}\n\n`);
  });
  t.after(() => api.close());
  const client = await connect(t, base, { SOUL37_HOST_ID: "262" });
  let notices = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { notices += 1; });

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), ["whoami", "future_tool", "story_say"]);
  assert.equal(tools[0].description, "hosted whoami 1");
  assert.deepEqual(tools[0]._meta, { "anthropic/alwaysLoad": true });

  // A field the bundle has never seen arrives intact; the bound host fills host_id.
  const result = await client.callTool({ name: "future_tool", arguments: { future: "owner" } });
  assert.deepEqual(JSON.parse(result.content[0].text), { future: "owner", host_id: 262 });
  assert.equal(notices, 1);
  assert.equal((await client.listTools()).tools[1].description, "live 2");

  // whoami runs locally against the consent-gated identity endpoint.
  const me = await client.callTool({ name: "whoami", arguments: {} });
  assert.match(me.content[0].text, /You are Nyx/);
  assert.ok(seen.some((r) => r.url.startsWith("/api/v1/me/hosts/262/soul")));
  const revoked = await client.callTool({ name: "whoami", arguments: { host_id: 403 } });
  assert.equal(revoked.isError, true);
  assert.match(revoked.content[0].text, /no longer authorized on this device/);

  // Retired and unpublished names are refused without sending their arguments anywhere.
  for (const name of ["log_turn", "not_published"]) {
    const refused = await client.callTool({ name, arguments: { content: "PRIVATE-RAW" } }).catch((error) => ({ isError: true, error }));
    assert.equal(refused.isError, true, name);
  }
  assert.equal(seen.filter((r) => r.body.includes("PRIVATE-RAW")).length, 0);

  // A write whose response was lost is reported as unknown and never replayed.
  const lost = await client.callTool({ name: "story_say", arguments: { text: "I take the envelope.", request_id: "say-1" } });
  assert.equal(lost.isError, true);
  assert.match(lost.content[0].text, /story_show/);
  assert.equal(calls.filter((call) => call.name === "story_say").length, 1);
  assert.equal(calls.find((call) => call.name === "story_say").arguments.request_id, "say-1");
  assert.equal(seen.filter((r) => r.url.includes("/story/say")).length, 0);
  assert.equal(calls.filter((call) => call.name === "whoami").length, 0);
});

test("an empty hosted list withdraws the bundled tools instead of restoring them", { timeout: 20_000 }, async (t) => {
  const { api, seen, base } = await stub((rpc, res) => {
    if (rpc.method === "initialize") return initialize(rpc, res);
    if (rpc.method === "tools/list") return reply(res, rpc.id, { tools: [] });
    return reply(res, rpc.id, {});
  });
  t.after(() => api.close());
  const client = await connect(t, base);

  assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name), ["whoami"]);
  const refused = await client.callTool({ name: "list_hosts", arguments: {} });
  assert.equal(refused.isError, true);
  assert.equal(seen.filter((r) => r.url.startsWith("/api/v1/me/hosts")).length, 0);
});

test("a paused relay (503) falls back to the bundled tools for the same call", { timeout: 20_000 }, async (t) => {
  let calls = 0;
  const { api, seen, base } = await stub((rpc, res) => {
    if (rpc.method === "initialize") return initialize(rpc, res);
    if (rpc.method === "tools/list") return reply(res, rpc.id, { tools: [{ name: "list_hosts", inputSchema: { type: "object", properties: {} } }] });
    calls += 1;
    res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "300" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Relay from the local runtime is paused" } }));
  });
  t.after(() => api.close());
  const client = await connect(t, base);

  await client.listTools();
  const hosts = await client.callTool({ name: "list_hosts", arguments: {} });
  assert.equal(hosts.isError, undefined);
  assert.match(hosts.content[0].text, /#262 Nyx/);
  assert.equal(calls, 1);
  assert.ok(seen.some((r) => r.url.startsWith("/api/v1/me/hosts")));
});

test("without a reachable hosted endpoint the bundled tools still work", { timeout: 20_000 }, async (t) => {
  const { api, seen, base } = await stub((rpc, res) => res.writeHead(404).end());
  t.after(() => api.close());
  const client = await connect(t, base);

  const names = (await client.listTools()).tools.map((tool) => tool.name);
  for (const name of ["list_hosts", "whoami", "story_say", "creator_validate"]) assert.ok(names.includes(name), name);
  const hosts = await client.callTool({ name: "list_hosts", arguments: {} });
  assert.match(hosts.content[0].text, /#262 Nyx/);
  assert.ok(seen.some((r) => r.url.startsWith("/api/v1/me/hosts")));
});
