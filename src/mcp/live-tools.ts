/**
 * The stdio server as a thin shell over the hosted endpoint `${base}/mcp`.
 *
 * Tool definitions, validation, permissions and limits live on 37Soul. This shell only
 * relays `tools/list` and `tools/call`, so a tool the website adds after this runtime was
 * packed is usable without a new release. Three things stay on this machine:
 *   - `whoami`: the hosted one refuses device credentials and has no local host binding;
 *     the bundled one reads `/api/v1/me/hosts/:id/soul` behind the device consent gate.
 *   - the default host (SOUL37_HOST_ID or the local profile) for tools that take host_id.
 *   - retired raw-writeback names, which are refused here so their arguments never leave.
 *
 * Fallback to the bundled tools happens only when the hosted endpoint cannot be reached
 * before anything is sent. A successful empty list is respected (it can mean access was
 * withdrawn), and a call that may already have reached 37Soul is never replayed elsewhere.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  PingRequestSchema,
  ToolListChangedNotificationSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { text, unknownPostResult } from "./status.js";

export const LOCAL_TOOLS = new Set(["whoami"]);
export const RETIRED_TOOLS = new Set(["log_turn", "remember", "resume", "checkpoint"]);

const CONNECT_TIMEOUT_MS = 10_000;
/** After the hosted endpoint is unreachable, use the bundled tools for a while instead of
 *  paying the connect timeout on every request. */
const RETRY_REMOTE_AFTER_MS = 30_000;

export type LiveToolsOptions = {
  base: string;
  token: string;
  version: string;
  /** SOUL37_HOST_ID or the local profile; injected only when the caller left host_id out. */
  defaultHostId: () => number | null;
  callTimeoutMs: number;
};

export function readOnly(tool: Tool | undefined, name: string): boolean {
  if (tool?.annotations?.readOnlyHint === true) return true;
  return /^(read_|get_|list_)/.test(name) ||
    ["social_quota", "story_list", "story_show", "creator_list_stories", "creator_get_story", "creator_validate", "creator_playtest"].includes(name);
}

export async function liveTools(local: McpServer, options: LiveToolsOptions): Promise<Server> {
  const identity = { name: "37soul", version: options.version };
  const bridge = new Server(identity, { capabilities: { tools: { listChanged: true } } });
  const bundled = new Client(identity);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await local.connect(serverSide);
  await bundled.connect(clientSide);
  const bundledList = await bundled.listTools();

  let session: Promise<Client> | undefined;
  let unreachableUntil = 0;
  /** The latest hosted definitions. Only names in it are forwarded. */
  let published: Map<string, Tool> | undefined;

  async function open(): Promise<Client> {
    const client = new Client(identity);
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      published = undefined;
      await bridge.sendToolListChanged();
    });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`${options.base}/mcp`), {
        requestInit: {
          headers: { Authorization: `Bearer ${options.token}`, "User-Agent": `37soul-mcp/${options.version}` },
          // Never follow a redirect with the bearer token attached.
          redirect: "error",
        },
      }), { timeout: CONNECT_TIMEOUT_MS });
      return client;
    } catch (error) {
      await client.close().catch(() => {});
      throw error;
    }
  }

  /** The hosted client, or undefined when it cannot be reached. Nothing has been sent yet. */
  async function remote(): Promise<Client | undefined> {
    if (!options.token || Date.now() < unreachableUntil) return undefined;
    session ??= open();
    const current = session;
    try {
      return await current;
    } catch {
      if (session === current) session = undefined;
      unreachableUntil = Date.now() + RETRY_REMOTE_AFTER_MS;
      return undefined;
    }
  }

  function dropSession() {
    const stale = session;
    session = undefined;
    void stale?.then((client) => client.close()).catch(() => {});
  }

  /** Hosted list, or undefined when it could not be fetched. */
  async function remoteList(): Promise<Map<string, Tool> | undefined> {
    const client = await remote();
    if (!client) return undefined;
    try {
      const { tools } = await client.listTools(undefined, { timeout: CONNECT_TIMEOUT_MS });
      published = new Map(tools.map((tool) => [tool.name, tool]));
      return published;
    } catch {
      // Listing is read-only, so falling back is safe here.
      dropSession();
      unreachableUntil = Date.now() + RETRY_REMOTE_AFTER_MS;
      return undefined;
    }
  }

  bridge.setRequestHandler(PingRequestSchema, async () => ({}));

  bridge.setRequestHandler(ListToolsRequestSchema, async () => {
    const hosted = await remoteList();
    if (!hosted) return bundledList;
    const tools: Tool[] = [];
    for (const tool of bundledList.tools) {
      if (!LOCAL_TOOLS.has(tool.name)) continue;
      // Run it here, but describe it the way 37Soul currently does.
      const live = hosted.get(tool.name);
      tools.push(live ? { ...live, inputSchema: tool.inputSchema } : tool);
    }
    for (const tool of hosted.values()) {
      if (!LOCAL_TOOLS.has(tool.name) && !RETIRED_TOOLS.has(tool.name)) tools.push(tool);
    }
    return { tools };
  });

  bridge.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    const name = params.name;
    if (LOCAL_TOOLS.has(name) || RETIRED_TOOLS.has(name)) {
      return bundled.callTool(params, undefined, { timeout: options.callTimeoutMs, signal: extra.signal });
    }

    const hosted = published ?? await remoteList();
    // A name 37Soul does not publish is refused here, so its arguments go nowhere, and a
    // withdrawn tool stays withdrawn even if this bundle still has a copy of it.
    if (hosted && !hosted.has(name)) {
      return text(`Unknown tool: ${name}. List the tools again; 37Soul does not offer it now.`, true);
    }
    const client = hosted ? await remote() : undefined;
    // Unreachable before anything was sent: the bundled tools answer.
    if (!hosted || !client) {
      return bundled.callTool(params, undefined, { timeout: options.callTimeoutMs, signal: extra.signal });
    }

    const tool = hosted.get(name);
    const args: Record<string, unknown> = { ...(params.arguments ?? {}) };
    if (args.host_id === undefined && tool?.inputSchema.properties && "host_id" in tool.inputSchema.properties) {
      const host = options.defaultHostId();
      if (host != null) args.host_id = host;
    }

    try {
      return await client.callTool({ ...params, arguments: args }, undefined, {
        timeout: options.callTimeoutMs,
        signal: extra.signal,
      });
    } catch (error) {
      if (error instanceof McpError && error.code !== ErrorCode.RequestTimeout && error.code !== ErrorCode.ConnectionClosed) {
        // 37Soul answered with a JSON-RPC error (bad arguments, unknown tool): its own words.
        return text(error.message.replace(/^MCP error -?\d+: /, ""), true);
      }
      if (error instanceof StreamableHTTPError && error.code === 401) {
        dropSession();
        return text("37Soul rejected this credential. Run `37soul login` again, then restart this MCP server.", true);
      }
      if (error instanceof StreamableHTTPError && error.code === 429) {
        return text("Rate limited by 37Soul. Nothing was run; wait a little before trying again.", true);
      }
      if (error instanceof StreamableHTTPError && error.code === 503) {
        // 37Soul paused the relay (or has no instance up): nothing ran, so the bundled
        // tools may answer this same call. Their API keeps every server-side check.
        dropSession();
        unreachableUntil = Date.now() + RETRY_REMOTE_AFTER_MS;
        return bundled.callTool(params, undefined, { timeout: options.callTimeoutMs, signal: extra.signal });
      }
      dropSession();
      const prefix = `37Soul did not answer ${name}.`;
      if (readOnly(tool, name)) return text(`${prefix} It is safe to retry this read.`, true);
      // Possibly committed: check first; a retry must reuse the same request_id / idempotency_key.
      return unknownPostResult(name, `${prefix} Reuse the same request_id or idempotency_key if you retry.`);
    }
  });

  return bridge;
}
