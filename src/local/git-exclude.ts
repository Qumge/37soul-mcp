/**
 * `.37soul/` git exclude maintenance.
 *
 * `ensureExclude` is the legacy entry point: it asks git for the exclude path
 * (`git rev-parse --git-path info/exclude`), which is correct inside
 * worktrees where `.git` is a file. The SessionStart path cannot afford a git
 * subprocess, so `ensureHandoffExclude` resolves the same path from the
 * filesystem and reuses the same append-only writer. Every failure is silent:
 * no git, a missing or unreadable `.git`, a read-only repo, or a missing
 * directory must never break the calling command.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";

export const EXCLUDE_ENTRY = ".37soul/";

export type RunGit = (
  args: string[],
  cwd: string,
) => Promise<{ code: number; stdout: string; stderr: string }>;

/** Append `EXCLUDE_ENTRY` to git's exclude file, preserving every user line. */
export async function ensureExclude(cwd: string, runGit: RunGit = defaultRunGit): Promise<void> {
  const result = await runGit(["rev-parse", "--git-path", "info/exclude"], cwd);
  if (result.code !== 0) return; // 不是 git 仓库：没有 exclude 可维护

  const excludePath = path.isAbsolute(result.stdout.trim()) ? result.stdout.trim() : path.join(cwd, result.stdout.trim());
  let existing = "";
  try {
    existing = await readFile(excludePath, "utf8");
  } catch {
    existing = "";
  }
  const lines = existing.split("\n");
  if (lines.some((line) => line.trim() === EXCLUDE_ENTRY)) return; // 已经有了，别写第二遍

  const separator = existing === "" || existing.endsWith("\n") ? "" : "\n";
  await mkdir(path.dirname(excludePath), { recursive: true });
  await writeFile(excludePath, `${existing}${separator}${EXCLUDE_ENTRY}\n`);
}

/**
 * Resolve `<repoRoot>/.git/info/exclude` without running git.
 *
 * Handles a normal checkout (`.git` directory), a worktree or submodule
 * (`.git` file with `gitdir: <path>`, relative paths resolved against
 * `repoRoot`), and a shared store (`<gitDir>/commondir`, resolved against
 * `gitDir`). A missing or unreadable `.git` yields null, and so does a pointer
 * whose resolved git dir or commondir target is not an existing directory —
 * a corrupt pointer must never make the caller create `<target>/info`.
 */
export async function resolveExcludePath(repoRoot: string): Promise<string | null> {
  const root = path.resolve(repoRoot);
  const entry = path.join(root, ".git");

  let entryStat;
  try {
    entryStat = await stat(entry);
  } catch {
    return null;
  }
  if (entryStat.isDirectory()) return path.join(entry, "info", "exclude");
  if (!entryStat.isFile()) return null;

  let pointer: string;
  try {
    pointer = await readFile(entry, "utf8");
  } catch {
    return null;
  }
  const firstLine = pointer.split(/\r?\n/, 1)[0].trim();
  if (!firstLine.startsWith("gitdir:")) return null;
  const target = firstLine.slice("gitdir:".length).trim();
  if (target === "") return null;
  const gitDir = path.resolve(root, target);
  if (!(await isDirectory(gitDir))) return null;

  let commonDir = gitDir;
  try {
    const common = (await readFile(path.join(gitDir, "commondir"), "utf8")).trim();
    if (common !== "") {
      const resolved = path.resolve(gitDir, common);
      if (!(await isDirectory(resolved))) return null;
      commonDir = resolved;
    }
  } catch {
    // No commondir (plain worktree or submodule): the gitdir itself is the store.
  }
  return path.join(commonDir, "info", "exclude");
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

/** Filesystem-only variant for the SessionStart hot path; never throws. */
export async function ensureHandoffExclude(repoRoot: string): Promise<void> {
  try {
    const excludePath = await resolveExcludePath(repoRoot);
    if (!excludePath) return;
    await ensureExclude(repoRoot, async () => ({ code: 0, stdout: excludePath, stderr: "" }));
  } catch {
    // best-effort only
  }
}

/** Whether `repoRoot` resolves to an exclude file that already lists `.37soul/`. */
export async function excludeStatus(
  repoRoot: string,
): Promise<{ path: string | null; excluded: boolean }> {
  const excludePath = await resolveExcludePath(repoRoot);
  if (!excludePath) return { path: null, excluded: false };
  try {
    const existing = await readFile(excludePath, "utf8");
    return {
      path: excludePath,
      excluded: existing.split("\n").some((line) => line.trim() === EXCLUDE_ENTRY),
    };
  } catch {
    return { path: excludePath, excluded: false };
  }
}

function defaultRunGit(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile("git", ["-C", cwd, ...args], { timeout: 5000 }, (error, stdout, stderr) => {
      const code = error && typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : error ? 1 : 0;
      resolve({ code, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}
