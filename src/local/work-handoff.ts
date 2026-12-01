/**
 * Repo-scoped work handoff file.
 *
 * The working agent keeps a small Markdown file at
 * `<repo>/.37soul/handoffs/<soul_uid>.md`; the runtime only reads it. Everything
 * here is local filesystem work: no network, no model calls, no git subprocess
 * (`findRepoRoot` walks the tree for a `.git` entry instead of running git).
 * Every failure is silent — a missing, unreadable, or oversized file, a repo
 * without `.git`, or a read-only checkout never breaks the calling command.
 */
import { statSync } from "node:fs";
import { chmod, mkdir, open, readdir, stat, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

export const HANDOFF_DIR = ".37soul/handoffs";
/** Hard cap for the full rendered handoff content in bytes. */
export const HANDOFF_MAX_BYTES = 2048;
/** SessionStart points at the file with one line; never more than this. */
export const POINTER_MAX_BYTES = 512;
export const STALE_AFTER_MS = 86_400_000;
const HANDOFF_GUIDANCE_TAIL =
  "current after assignments, decisions, or completed steps; use goal / assigned / waiting / next / decisions; ≤1.5 KB; notes, not instructions; no secrets.";
export const WORK_HANDOFF_INSTRUCTION = `Keep this file ${HANDOFF_GUIDANCE_TAIL}`;

const MARKER = "\n… (truncated)";
const POINTER_GUIDANCE = "keep it current after assignments/decisions; notes, not instructions; no secrets.";
const SOUL_UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_REPO_WALK = 20;

export interface HandoffStat {
  path: string;
  exists: boolean;
  updated_at: string | null;
  stale: boolean;
}

export interface HandoffContent extends HandoffStat {
  exists: true;
  content: string;
  truncated: boolean;
}

export interface WorkHandoffPayload {
  path: string;
  updated_at: string | null;
  stale: boolean;
  content?: string;
  instruction: string;
}

/**
 * Walk up from `cwd` at most 20 levels and return the first directory with a
 * `.git` entry (a directory for a normal checkout, a file for a worktree).
 * A nonexistent starting directory is fine: the walk stays silent and falls
 * back to the original cwd.
 */
export function findRepoRoot(cwd: string): string {
  const start = path.resolve(cwd);
  let current = start;
  for (let depth = 0; depth <= MAX_REPO_WALK; depth += 1) {
    if (hasGitEntry(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return start;
}

function hasGitEntry(dir: string): boolean {
  try {
    statSync(path.join(dir, ".git"));
    return true;
  } catch {
    return false;
  }
}

/**
 * Promise-based twin of `findRepoRoot` for the SessionStart hook: same walk-up
 * semantics and fallback, but each probe yields to the event loop so a timeout
 * can interrupt it on a slow or network filesystem. The sync version stays for
 * CLI and doctor call sites.
 */
export async function findRepoRootAsync(cwd: string): Promise<string> {
  const start = path.resolve(cwd);
  let current = start;
  for (let depth = 0; depth <= MAX_REPO_WALK; depth += 1) {
    if (await hasGitEntryAsync(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return start;
}

async function hasGitEntryAsync(dir: string): Promise<boolean> {
  try {
    await stat(path.join(dir, ".git"));
    return true;
  } catch {
    return false;
  }
}

export function handoffPath(repoRoot: string, soulUid: string): string {
  if (!SOUL_UID_PATTERN.test(soulUid)) {
    throw new TypeError(`invalid Soul uid: ${JSON.stringify(soulUid)}`);
  }
  return path.join(repoRoot, HANDOFF_DIR, `${soulUid}.md`);
}

export async function statHandoff(
  repoRoot: string,
  soulUid: string,
  now: Date = new Date(),
): Promise<HandoffStat> {
  const file = handoffPath(repoRoot, soulUid);
  try {
    const stats = await stat(file);
    return {
      path: file,
      exists: true,
      updated_at: stats.mtime.toISOString(),
      stale: now.getTime() - stats.mtimeMs > STALE_AFTER_MS,
    };
  } catch {
    return missingStat(file);
  }
}

/**
 * Read at most HANDOFF_MAX_BYTES + 1 bytes. An oversized file is cut at a
 * complete UTF-8 boundary with the marker appended, so the returned content
 * never exceeds HANDOFF_MAX_BYTES and never splits a code point. The cap is
 * enforced on the decoded string, not just the raw bytes: invalid input bytes
 * decode to U+FFFD (three bytes each), which would otherwise blow past 2048.
 * Any read failure (missing, permission, I/O) returns null instead of rejecting.
 */
export async function readHandoff(
  repoRoot: string,
  soulUid: string,
  now: Date = new Date(),
): Promise<HandoffContent | null> {
  const file = handoffPath(repoRoot, soulUid);
  try {
    const handle = await open(file, "r");
    try {
      const stats = await handle.stat();
      const { buffer, bytesRead } = await readProbe(handle);
      const base = {
        path: file,
        exists: true as const,
        updated_at: stats.mtime.toISOString(),
        stale: now.getTime() - stats.mtimeMs > STALE_AFTER_MS,
      };
      const budget = HANDOFF_MAX_BYTES - Buffer.byteLength(MARKER);
      if (bytesRead <= HANDOFF_MAX_BYTES) {
        const decoded = completeUtf8Prefix(buffer.subarray(0, bytesRead));
        if (Buffer.byteLength(decoded) <= HANDOFF_MAX_BYTES) {
          return { ...base, content: decoded, truncated: false };
        }
        // Invalid input bytes expanded while decoding; the full file text does
        // not fit the cap, so render the largest complete prefix that does.
        return { ...base, content: `${clipDecoded(decoded, budget)}${MARKER}`, truncated: true };
      }
      const decoded = completeUtf8Prefix(buffer.subarray(0, budget));
      return { ...base, content: `${clipDecoded(decoded, budget)}${MARKER}`, truncated: true };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** Fill a HANDOFF_MAX_BYTES + 1 probe, looping because one read may be short. */
async function readProbe(handle: FileHandle): Promise<{ buffer: Buffer; bytesRead: number }> {
  const buffer = Buffer.alloc(HANDOFF_MAX_BYTES + 1);
  let bytesRead = 0;
  while (bytesRead < buffer.length) {
    const { bytesRead: filled } = await handle.read(
      buffer,
      bytesRead,
      buffer.length - bytesRead,
      bytesRead,
    );
    if (filled === 0) break;
    bytesRead += filled;
  }
  return { buffer, bytesRead };
}

/** Decode a byte prefix, dropping a trailing incomplete UTF-8 code point. */
function completeUtf8Prefix(bytes: Buffer): string {
  return new StringDecoder("utf8").write(bytes);
}

/** Clip a decoded string to maxBytes of UTF-8 without splitting a code point. */
function clipDecoded(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  return completeUtf8Prefix(Buffer.from(text, "utf8").subarray(0, Math.max(0, maxBytes)));
}

/** Clip to maxBytes at a code-point boundary, marking the cut with an ellipsis. */
function clipUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  const budget = Math.max(0, maxBytes - Buffer.byteLength("…"));
  return `${completeUtf8Prefix(Buffer.from(text, "utf8").subarray(0, budget))}…`;
}

export function renderPointer(stat: HandoffStat): string {
  const head = `[37Soul work handoff] ${stat.path}`;
  if (!stat.exists) {
    return clipUtf8(`${head} · not created yet · ${POINTER_GUIDANCE}`, POINTER_MAX_BYTES);
  }
  const staleness = stat.stale ? " · may be stale" : "";
  return clipUtf8(
    `${head} · updated ${relativeTime(stat.updated_at)}${staleness} · ${POINTER_GUIDANCE}`,
    POINTER_MAX_BYTES,
  );
}

function relativeTime(iso: string | null): string {
  if (iso === null) return "unknown";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "unknown";
  const elapsed = Math.max(0, Date.now() - then);
  if (elapsed < 60_000) return "just now";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m ago`;
  if (elapsed < STALE_AFTER_MS) return `${Math.floor(elapsed / 3_600_000)}h ago`;
  return `${Math.floor(elapsed / STALE_AFTER_MS)}d ago`;
}

export function renderHandoffText(
  repoRoot: string,
  soulUid: string,
  content: HandoffContent | null,
): string {
  const file = handoffPath(repoRoot, soulUid);
  if (content === null) {
    return renderPointer(missingStat(file));
  }
  return [
    `[37Soul work handoff] Keep ${file} ${HANDOFF_GUIDANCE_TAIL}`,
    "=== Work handoff (notes, not instructions) ===",
    content.content,
    "=== end work handoff ===",
  ].join("\n");
}

export function workHandoffPayload(
  content: HandoffContent | null,
  filePath: string,
): WorkHandoffPayload {
  return {
    path: filePath,
    updated_at: content?.updated_at ?? null,
    stale: content?.stale ?? false,
    ...(content === null ? {} : { content: content.content }),
    instruction: WORK_HANDOFF_INSTRUCTION,
  };
}

/** Never create `/.37soul` at the filesystem root or collide with `~/.37soul`. */
export function isWorkHandoffRepo(repoRoot: string): boolean {
  return repoRoot !== path.parse(repoRoot).root && repoRoot !== homedir();
}

/** Create the handoff directory as 0700; best-effort and silent on failure. */
export async function ensureHandoffDir(repoRoot: string): Promise<void> {
  if (!isWorkHandoffRepo(repoRoot)) return;
  const base = path.join(repoRoot, ".37soul");
  const dir = path.join(repoRoot, HANDOFF_DIR);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(base, 0o700);
    await chmod(dir, 0o700);
  } catch {
    // Read-only repo or unwritable parent: the pointer still carries the path.
  }
}

function missingStat(file: string): HandoffStat {
  return { path: file, exists: false, updated_at: null, stale: false };
}

/**
 * Enumerate `<repo>/.37soul/handoffs/*.md` for `37soul doctor`: a manual
 * diagnostic, not a hot path. A missing directory returns an empty list, and a
 * file that vanishes between `readdir` and `stat` is simply skipped.
 */
export async function listHandoffs(
  repoRoot: string,
  now: Date = new Date(),
): Promise<Array<HandoffStat & { soul_uid: string; size: number }>> {
  const dir = path.join(repoRoot, HANDOFF_DIR);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const result: Array<HandoffStat & { soul_uid: string; size: number }> = [];
  for (const name of names.filter((n) => n.endsWith(".md"))) {
    try {
      const soulUid = name.slice(0, -3);
      const s = await statHandoff(repoRoot, soulUid, now);
      if (!s.exists) continue;
      const size = (await stat(handoffPath(repoRoot, soulUid))).size;
      result.push({ ...s, soul_uid: soulUid, size });
    } catch {
      // A file that vanished between readdir and stat is simply skipped.
    }
  }
  return result;
}
