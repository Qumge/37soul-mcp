import {contextAlreadyDelivered,contextDigest,recordContextDelivery,invalidateContextDelivery} from './agentd/context-delivery.js';
/** Native hooks deliver local soul-assets context and source pointers only.
 * Legacy raw spool and remote/cached repository brief injection are retired.
 * Errors stay off stdout and never prevent the host session from starting.
 */

import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { GitStateResult } from "./agentd/git-state.js";
import { dataRoot } from "./install.js";
import { loadState } from "./agentd/state.js";
import type { RuntimeEvent, RuntimeEventKind } from "./adapters/types.js";
import {RUNTIME_KINDS} from "./assets/protocol.js";
import type { RuntimeKind } from "./assets/protocol.js";
import { sendWriter } from "./local/writer.js";
import { resolveLocalAssetsProfileSync } from "./local/profiles.js";
import { openStore, StoreError } from "./local/store.js";
import { bindingKey } from "./local/bindings.js";
import { ownerContextInput } from "./sync/client.js";
import { selectContext } from "./assets/context.js";
import { readSourceTailWindow } from "./agentd/source-index.js";
import { hostSpec } from "./hosts/registry.js";
import { parseHookPayload } from "./hosts/shared.js";
import {findRepoRootAsync, isWorkHandoffRepo, ensureHandoffDir, statHandoff, renderPointer} from "./local/work-handoff.js";
import {ensureHandoffExclude} from "./local/git-exclude.js";

export interface HookDeps {
  home: string;
  agentKind: string;
  fetch: typeof fetch;
  stdin: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  getGitState?: (cwd: string) => Promise<GitStateResult>;
  /** Whole-hook processing budget; defaults to 300ms for context/completion events, 50ms otherwise. */
  timeoutMs?: number;
}

export function wrapAdditionalContext(text: string, eventName: "SessionStart" | "UserPromptSubmit" = "SessionStart"): string {
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: eventName, additionalContext: text },
  });
}

/** The old entry point now uses exactly the current assets-only hook path. */
export async function runHook(deps: HookDeps): Promise<number> {
  return runHookCommand({ ...deps, event: "SessionStart" });
}

/** 给整体调用加预算；超时抛错，由调用方保持静默。 */
class HookBudgetExceeded extends Error {}

interface HookBudget {
  check(): void;
  remaining(): number;
}

function withBudget<T>(ms: number, work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new HookBudgetExceeded(`hook budget of ${ms}ms exceeded`)), ms);
    work().then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

// ── v2：`37soul hook --agent <kind> --event <事件名>`（设计 §6.3） ─────────────
//
// Context delivery and durable Stop boundaries share a 300ms processing deadline.
// Other lifecycle notifications use 50ms; no hook waits for cloud/model work.

export interface HookCommandDeps extends HookDeps {
  event: string;
  now?: () => number;
}

export async function runHookCommand(deps: HookCommandDeps): Promise<number> {
  const defaultMs = ["SessionStart", "UserPromptSubmit", "Stop"].includes(deps.event) ? 300 : 50;
  const ms = typeof deps.timeoutMs === "number" && Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0
    ? deps.timeoutMs : defaultMs;
  const deadline = performance.now() + ms;
  let active = true;
  const budget: HookBudget = {
    check() {
      if (!active || performance.now() >= deadline) throw new HookBudgetExceeded("hook budget exceeded");
    },
    remaining() {
      this.check();
      return Math.max(1, Math.ceil(deadline - performance.now()));
    },
  };
  try {
    return await withBudget(ms, () => runWithinBudget(deps, budget));
  } catch (error) {
    if (!(error instanceof HookBudgetExceeded)) deps.stderr(`37soul hook: ${(error as Error).message}\n`);
    return 0;
  } finally {
    // In-flight local reads can settle later; they must not deliver stale output
    // or initiate another IPC request after the host has continued.
    active = false;
  }
}

async function runWithinBudget(deps: HookCommandDeps, budget: HookBudget): Promise<number> {
  try {
    budget.check();
    let payload: Record<string, any>;
    try {
      payload = JSON.parse(deps.stdin) as Record<string, any>;
    } catch {
      deps.stderr("37soul hook: stdin was not valid JSON\n");
      return 0;
    }

    const root = dataRoot(deps.home);
    // Global pause exits before local runtime events or context injection.
    const state = await loadState(root);
    budget.check();
    if (state.paused) return 0;

    const host = hostSpec(deps.agentKind);
    // Unknown kinds get no native capability or legacy fallback.
    const parsed = (host?.hook.parsePayload ?? parseHookPayload)(payload);
    const sessionId = parsed.sessionId;
    // Assets mode (soul-assets/v1): deliver the runtime event to the local writer.
    // SessionStart is awaited: a first-time session has no binding yet, and the
    // writer creates it while handling this event. Injecting concurrently would
    // read the snapshot before that binding commits (first-session race).
    const sourcePath = parsed.transcriptPath;
    let sourceTurnRefs: string[] | undefined = parsed.sourceTurnRefs;
    let sourceEndOffset: number | undefined;
    let sourceObservation: {root_ref: string; observed: import("./agentd/source-index.js").SourceWindowIdentity} | undefined;
    if (deps.event === "Stop" && sourcePath) {
      try {
        const window = await readSourceTailWindow(sourcePath);
        if (window !== null) {
          const transcript = window.text;
          if (host?.hook.observeTurn) {
            const turn = host.hook.observeTurn(transcript);
            sourceTurnRefs = []; // no model job until the writer resolves completion
            if (turn) sourceObservation = {root_ref: turn.root_ref, observed: {
              ...window.identity,
              start: window.start + turn.root_offset,
              sha256: createHash("sha256").update(window.bytes.subarray(turn.root_offset)).digest("hex"),
            }};
          } else if (host?.hook.completedTurnRefs) sourceTurnRefs = host.hook.completedTurnRefs(transcript);
          if (sourceTurnRefs && sourceTurnRefs.length === 0) sourceTurnRefs = [];
          // Freeze the endpoint this Stop actually read: the drain may run much
          // later, after the transcript has grown past the 4MiB tail window.
          sourceEndOffset = window.end;
        }
      } catch {
        // A missing/unreadable transcript leaves the old event-ref range intact.
      }
    }
    budget.check();
    const runtimeEvent = emitRuntimeEvent(
      root, deps.agentKind, deps.event, sessionId, budget, sourcePath, sourceTurnRefs, sourceEndOffset, sourceObservation,
    ).catch(() => {});
    // SessionStart needs the binding before injecting. Stop is the completed-turn
    // event whose source pointer must reach the writer before the host exits.
    if (deps.event === "SessionStart" || deps.event === "Stop" || deps.event === "UserPromptSubmit") await runtimeEvent;
    else void runtimeEvent;
    budget.check();

    const channel = host?.hook.injectionChannel ?? "none";
    const assetsForHint = resolveLocalAssetsProfileSync(root);
    if (deps.agentKind === "claude-code" && assetsForHint && sessionId && ["PreCompact", "PostCompact", "SessionStart", "SessionEnd"].includes(deps.event)) {
      invalidateContextDelivery(root,{profile_id:assetsForHint.profile_id,device_id:assetsForHint.device_id,runtime_kind:deps.agentKind,native_session_id:sessionId});
      budget.check();
    }
    const hint = assetsForHint && sessionId && sessionId !== "unknown" && sessionId.length <= 256 && (RUNTIME_KINDS as readonly string[]).includes(deps.agentKind)
      ? `[37Soul local connection] Native session context (local only): --agent ${deps.agentKind} --session '${sessionId.replace(/'/g, "'\\''")}'. Use 37soul hosts to list owned Souls after account login. When the user chooses one, run 37soul connect --name <displayed-name> or --host <numeric-host-id> with these exact flags. Read identity through 37soul whoami only after selection; do not start remote MCP OAuth or expose credentials.`
      : "";
    let delivered = false;
    const deliver = (text: string) => {
      budget.check();
      const document = JSON.parse(text);
      if (hint) document.hookSpecificOutput.additionalContext += `\n\n${hint}`;
      delivered = true;
      const output = document.hookSpecificOutput;
      deps.stdout(`${host?.hook.formatContext ? host.hook.formatContext(output.additionalContext, output.hookEventName) : JSON.stringify(document)}\n`);
    };
    const deliverHint = (event: "SessionStart" | "UserPromptSubmit") => {
      budget.check();
      if (!delivered && hint) deps.stdout(`${host?.hook.formatContext ? host.hook.formatContext(hint, event) : wrapAdditionalContext(hint, event)}\n`);
    };
    if (deps.event === "SessionStart" && channel === "SessionStart") {

      // Assets mode (soul-assets/v1): inject the bound Soul's current context instead
      // of the repo brief. Read-only binding lookup + the shared byte-budgeted
      // renderer; the repo brief is never fetched here, and the injected receipt is
      // recorded through the writer only after actual stdout delivery.
      const assets = resolveLocalAssetsProfileSync(root);
      if (assets) {
        const allowHint = await injectSoulContext(
          root, deps.home, assets, deps.agentKind, sessionId, deliver, budget, "session", "SessionStart", sourcePath ?? "", 4096 - Buffer.byteLength(hint, "utf8") - 2, parsed.cwd ?? null,
        );
        if (allowHint) deliverHint("SessionStart");
        return 0;
      }

      return 0; // Missing/damaged assets metadata never enables old brief injection.
    }

    if (deps.event === "UserPromptSubmit" && (!host?.hook.formatContext || channel === "UserPromptSubmit")) {
      const assets = resolveLocalAssetsProfileSync(root);
      if (assets) {
        const prompt = parsed.prompt ?? "";
        if (prompt.trim() !== "") {
          const allowHint = await injectSoulContext(
            root, deps.home, assets, deps.agentKind, sessionId, deliver, budget, prompt, "UserPromptSubmit", sourcePath ?? "", 4096 - Buffer.byteLength(hint, "utf8") - 2,
          );
          if (allowHint) deliverHint("UserPromptSubmit");
          return 0;
        }
      }
    }
    return 0; // 其余事件：stdout 必须为空
  } catch (error) {
    if (!(error instanceof HookBudgetExceeded)) {
      budget.check();
      deps.stderr(`37soul hook: ${(error as Error).message}\n`);
    }
    return 0;
  }
}

/** hook 事件 → RuntimeEvent 种类（assets 模式才发送）。非四类运行时直接不发。 */
const RUNTIME_EVENT_KINDS: Record<string, RuntimeEventKind> = {
  SessionStart: "resume",
  Stop: "turn_completed",
  PreCompact: "compact",
  UserPromptSubmit: "request",
};

/**
 * Assets-mode runtime-event emission（Task 4）。只在 accounts index 里有
 * `soul_sync_mode === "assets_only"` 的单一本地 profile、且确有 session id 时才发；
 * 事件带 `SOUL37_INTERNAL_JOB_UID`（内部提炼任务标记），writer 用它防递归。
 * Context/completion events wait only within the shared foreground budget.
 * Requests already accepted by the writer may commit after the hook exits.
 */
async function emitRuntimeEvent(
  root: string,
  agentKind: string,
  hookEvent: string,
  sessionId: string,
  budget: HookBudget,
  sourcePath: string | null,
  sourceTurnRefs?: string[],
  sourceEndOffset?: number,
  sourceObservation?: {root_ref: string; observed: import("./agentd/source-index.js").SourceWindowIdentity},
): Promise<void> {
  if (sessionId === "unknown" || !hostSpec(agentKind)?.hook.emitsRuntimeEvents) return;
  const kind = RUNTIME_EVENT_KINDS[hookEvent];
  if (!kind) return;
  const assets = resolveLocalAssetsProfileSync(root);
  if (!assets) return; // No assets profile: remain local and silent, never use legacy protocols.

  const event: RuntimeEvent = {
    key: {
      profile_id: assets.profile_id,
      device_id: assets.device_id,
      runtime_kind: agentKind as RuntimeKind,
      native_session_id: sessionId,
    },
    event_ref: randomUUID(),
    kind,
    ...(sourceTurnRefs !== undefined ? { source_turn_refs: sourceTurnRefs.slice() } : {}),
    internal_job_uid: process.env.SOUL37_INTERNAL_JOB_UID ?? null,
  };
  await sendWriter(root, {
    request_uid: randomUUID(),
    profile_id: assets.profile_id,
    command: "runtime_event",
    // source_path is the host's own transcript location, verbatim and unvalidated
    // here — the writer validates (absolute, existing regular file) before it is
    // ever persisted as a path pointer. Never synthesized for runtimes that omit it.
    payload: {
      event,
      ...(sourcePath !== null ? { source_path: sourcePath } : {}),
      ...(sourceEndOffset !== undefined ? { source_end_offset: sourceEndOffset } : {}),
      ...(hookEvent === "Stop" && hostSpec(agentKind)?.hook.observeTurn ? {completion_capture_required: true} : {}),
      ...(sourceObservation ? {source_observation: sourceObservation} : {}),
    },
  }, { timeoutMs: budget.remaining() });
}

/** Keep enough budget after the optional handoff pointer to deliver the soul context. */
export const POINTER_BUDGET_MARGIN_MS = 50;

/** Resolve `work` within `ms`, otherwise return `fallback`; late work is ignored. */
export async function withTimeBox<T>(ms: number, work: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), Math.max(1, ms));
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Build the optional SessionStart work handoff pointer. The soul context is
 * mandatory and the pointer is not: when the shared hook budget is below the
 * margin the pointer is skipped, and the lookup races a timer so a slow disk
 * cannot hold delivery past the deadline. `build` is injectable for tests.
 */
export async function renderSessionStartPointer(
  cwd: string,
  soulUid: string,
  remainingMs: number,
  build: () => Promise<string> = async () => {
    const repoRoot = await findRepoRootAsync(cwd);
    if (!isWorkHandoffRepo(repoRoot)) return "";
    await ensureHandoffDir(repoRoot);
    await ensureHandoffExclude(repoRoot);
    return renderPointer(await statHandoff(repoRoot, soulUid));
  },
): Promise<string> {
  if (remainingMs < POINTER_BUDGET_MARGIN_MS) return "";
  const work = Promise.resolve().then(build).catch(() => "");
  return withTimeBox(Math.max(1, remainingMs - POINTER_BUDGET_MARGIN_MS), work, "");
}

/**
 * Assets-mode Soul-context injection (Task 6). The bound native session is looked
 * up from the snapshot and never written here — binding creation stays with the
 * writer/scheduler. On SessionStart this is not strictly read-only on disk: it may
 * create the local `.37soul/handoffs/` directory and add `.37soul/` to
 * `.git/info/exclude`; both are best-effort local filesystem work. The context is
 * rendered by the shared selector, delivered to stdout, and only then is the
 * `injected` receipt recorded through the writer.
 * A missing binding, an empty render, or a missing writer never fails the session.
 *
 * Task 7 trust gate: Codex hooks execute only after the user trusts them, and no
 * authorized live probe has confirmed our hook. A config write WE performed must
 * never make injection green — an untrusted Codex hook skips injection entirely
 * (no stdout, no injected receipt).
 */
async function injectSoulContext(
  root: string,
  home: string,
  assets: { profile_id: string; device_id: string },
  agentKind: string,
  sessionId: string,
  stdout: (text: string) => void,
  budget: HookBudget,
  taskHint = "session",
  outputEvent: "SessionStart" | "UserPromptSubmit" = "SessionStart",
  sourceEpoch = "",
  contextBudgetBytes = 4096,
  cwd: string | null = null,
): Promise<boolean> {
  budget.check();
  const store = await openStore(root, assets.profile_id);
  try {
    budget.check();
    const snap = await store.read();
    budget.check();
    const key = bindingKey({
      profile_id: assets.profile_id,
      device_id: assets.device_id,
      runtime_kind: agentKind as RuntimeKind,
      native_session_id: sessionId,
    });
    const binding = snap.bindings[key];
    if (!binding || binding.state !== "bound") return true;

    let input;
    try {
      input = ownerContextInput(snap, binding.soul_uid, binding, taskHint);
    } catch (error) {
      // Revoked identity/device: never inject a cached private identity. Local
      // originals are handled inside ownerContextInput and remain available.
      if (error instanceof StoreError && error.code === "identity_not_authorized") return true;
      throw error;
    }
    const bundle = selectContext({...input,budgetBytes:Math.max(128,contextBudgetBytes)},{identityBudgetBytes:2048});
    budget.check();
    if (typeof bundle.rendered_text !== "string" || bundle.rendered_text.trim() === "") return true;

    const digest = contextDigest(bundle.rendered_text);
    if (agentKind === "claude-code" && outputEvent === "UserPromptSubmit" && await contextAlreadyDelivered(root,binding,digest,sourceEpoch)) { budget.check(); return false; }
    budget.check();
    // Cache I/O is an authority boundary: no awaited operation may expose an older binding.
    const current=await store.read();budget.check();
    const active=resolveLocalAssetsProfileSync(root),latest=current.bindings[key];
    if(!active||active.profile_id!==assets.profile_id||active.device_id!==assets.device_id||current.owner_id!==snap.owner_id||current.cloud_device_uid!==snap.cloud_device_uid||current.device_id!==snap.device_id||!latest||latest.state!=="bound"||latest.binding_uid!==binding.binding_uid||latest.revision!==binding.revision||latest.soul_uid!==binding.soul_uid)return false;
    try{const verified=selectContext({...ownerContextInput(current,latest.soul_uid,latest,taskHint),budgetBytes:Math.max(128,contextBudgetBytes)},{identityBudgetBytes:2048});if(contextDigest(verified.rendered_text)!==digest)return false;}
    catch{return false;}
    budget.check();
    // SessionStart points at the repo's work handoff file with one line. The
    // pointer is optional; the soul context is not. Skip it when the shared
    // budget is nearly spent and time-box the local filesystem work, so a slow
    // disk cannot consume the deadline that delivery below still needs. No
    // network, no git subprocess, and any failure leaves delivery untouched.
    let workPointer = "";
    if (outputEvent === "SessionStart" && cwd) {
      try {
        workPointer = await renderSessionStartPointer(cwd, latest.soul_uid, budget.remaining());
      } catch {
        workPointer = "";
      }
    }
    // Deliver first, then record the receipt — an injected receipt must only exist
    // after the context actually reached the session. The pointer rides along but
    // the digest and receipt stay bound to the soul context alone.
    const deliveredText = workPointer ? `${bundle.rendered_text}\n\n${workPointer}` : bundle.rendered_text;
    stdout(`${wrapAdditionalContext(deliveredText, outputEvent)}\n`);
    if (agentKind === "claude-code") { recordContextDelivery(root,binding,digest,sourceEpoch); budget.check(); }
    await sendWriter(root, {
      request_uid: randomUUID(),
      profile_id: assets.profile_id,
      command: "record_receipt",
      payload: { binding, bundle, stage: "injected" },
    }, { timeoutMs: budget.remaining() });
    return true;
  } finally {
    await store.close();
  }
}
