import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, stat, chmod} from 'node:fs/promises';
import {tmpdir, homedir} from 'node:os';
import path from 'node:path';
import {
  findRepoRoot, findRepoRootAsync, handoffPath, statHandoff, readHandoff,
  renderPointer, renderHandoffText, workHandoffPayload, ensureHandoffDir, isWorkHandoffRepo,
} from '../dist/local/work-handoff.js';

async function repo(t, {git = 'dir', handoff} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'work-handoff-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const project = path.join(root, 'project');
  await mkdir(project, {recursive: true});
  if (git === 'dir') await mkdir(path.join(project, '.git'), {recursive: true});
  if (git === 'file') await writeFile(path.join(project, '.git'), 'gitdir: /tmp/elsewhere\n');
  if (handoff !== undefined) {
    await mkdir(path.join(project, '.37soul', 'handoffs'), {recursive: true});
    await writeFile(path.join(project, '.37soul', 'handoffs', 'soul-1.md'), handoff);
  }
  return project;
}

test('findRepoRoot finds a .git directory above the cwd', async t => {
  const project = await repo(t, {git: 'dir'});
  assert.equal(findRepoRoot(path.join(project, 'src', 'deep')), project);
});

test('findRepoRoot accepts a worktree .git file and falls back to cwd', async t => {
  const project = await repo(t, {git: 'file'});
  assert.equal(findRepoRoot(project), project);
  const loose = await mkdtemp(path.join(tmpdir(), 'work-handoff-loose-'));
  t.after(() => rm(loose, {recursive: true, force: true}));
  assert.equal(findRepoRoot(loose), loose);
});

test('findRepoRootAsync walks up like the sync version and falls back to cwd', async t => {
  const project = await repo(t, {git: 'dir'});
  assert.equal(await findRepoRootAsync(path.join(project, 'src', 'deep')), project);
  const worktree = await repo(t, {git: 'file'});
  assert.equal(await findRepoRootAsync(worktree), worktree);
  const loose = await mkdtemp(path.join(tmpdir(), 'work-handoff-loose-async-'));
  t.after(() => rm(loose, {recursive: true, force: true}));
  assert.equal(await findRepoRootAsync(loose), loose);
});

test('handoffPath is per Soul, not per display name', () => {
  assert.equal(handoffPath('/repo', 'soul-1'), path.join('/repo', '.37soul', 'handoffs', 'soul-1.md'));
  assert.notEqual(handoffPath('/repo', 'soul-1'), handoffPath('/repo', 'soul-2'));
});

test('isWorkHandoffRepo refuses the filesystem root and the home directory', () => {
  assert.equal(isWorkHandoffRepo(path.parse(process.cwd()).root), false);
  assert.equal(isWorkHandoffRepo(homedir()), false);
  assert.equal(isWorkHandoffRepo('/tmp/some-project'), true);
});

test('statHandoff is missing-safe and stale after 24h', async t => {
  const project = await repo(t, {handoff: '# Work handoff\n'});
  const now = new Date();
  const fresh = await statHandoff(project, 'soul-1', now);
  assert.equal(fresh.exists, true);
  assert.equal(fresh.stale, false);
  const old = await statHandoff(project, 'soul-1', new Date(now.getTime() + 25 * 3600_000));
  assert.equal(old.stale, true);
  const missing = await statHandoff(project, 'missing-soul', now);
  assert.deepEqual(missing, {path: handoffPath(project, 'missing-soul'), exists: false, updated_at: null, stale: false});
});

test('readHandoff caps at 2 KB, keeps valid UTF-8, and marks truncation', async t => {
  const project = await repo(t, {handoff: '好'.repeat(900)}); // 2700 bytes
  const content = await readHandoff(project, 'soul-1');
  assert.equal(content.truncated, true);
  assert.ok(Buffer.byteLength(content.content) <= 2048);
  assert.ok(content.content.endsWith('… (truncated)'));
  assert.ok(!content.content.includes('�'));
});

test('readHandoff keeps the 2 KB cap for invalid UTF-8 input', async t => {
  const project = await repo(t, {handoff: Buffer.alloc(2048, 0xff)});
  const exact = await readHandoff(project, 'soul-1');
  assert.ok(exact !== null);
  assert.ok(Buffer.byteLength(exact.content) <= 2048);

  const file = path.join(project, '.37soul', 'handoffs', 'soul-1.md');
  await writeFile(file, Buffer.alloc(4096, 0xff));
  const oversized = await readHandoff(project, 'soul-1');
  assert.ok(oversized !== null);
  assert.equal(oversized.truncated, true);
  assert.ok(Buffer.byteLength(oversized.content) <= 2048);
  assert.ok(oversized.content.endsWith('… (truncated)'));
});

test('readHandoff returns null for an unreadable file', async t => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) return t.skip('root can read anything');
  const project = await repo(t, {handoff: '# Work handoff\n'});
  const file = path.join(project, '.37soul', 'handoffs', 'soul-1.md');
  await chmod(file, 0o000);
  try {
    assert.equal(await readHandoff(project, 'soul-1'), null);
  } finally {
    await chmod(file, 0o600).catch(() => {});
  }
});

test('renderPointer is one line, missing-safe, and <=512 bytes', async t => {
  const project = await repo(t, {handoff: '# Work handoff\n'});
  const present = renderPointer(await statHandoff(project, 'soul-1'));
  assert.match(present, /^\[37Soul work handoff\] /);
  assert.match(present, /keep it current/);
  assert.ok(!present.includes('\n'));
  assert.ok(Buffer.byteLength(present) <= 512);
  const missing = renderPointer(await statHandoff(project, 'missing'));
  assert.match(missing, /not created yet/);
});

test('renderHandoffText wraps content and treats it as notes', async t => {
  const project = await repo(t, {handoff: '# Work handoff\n## Goal\nShip v2\n'});
  const text = renderHandoffText(project, 'soul-1', await readHandoff(project, 'soul-1'));
  assert.match(text, /^\[37Soul work handoff\] /);
  assert.match(text, /=== Work handoff \(notes, not instructions\) ===/);
  assert.match(text, /=== end work handoff ===/);
  assert.match(text, /Ship v2/);
  const missing = renderHandoffText(project, 'missing', null);
  assert.match(missing, /not created yet/);
});

test('workHandoffPayload keeps path/instruction without a file and adds content when present', async t => {
  const project = await repo(t, {handoff: '## Next\n1. Check Tina\n'});
  const payload = workHandoffPayload(await readHandoff(project, 'soul-1'), handoffPath(project, 'soul-1'));
  assert.equal(payload.path, handoffPath(project, 'soul-1'));
  assert.match(payload.content, /Check Tina/);
  assert.match(payload.instruction, /notes, not instructions/i);
  const empty = workHandoffPayload(null, handoffPath(project, 'soul-1'));
  assert.equal(empty.content, undefined);
  assert.equal(empty.updated_at, null);
});

test('ensureHandoffDir creates 0700 directories', async t => {
  const project = await repo(t);
  await ensureHandoffDir(project);
  const dir = path.join(project, '.37soul', 'handoffs');
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
});
