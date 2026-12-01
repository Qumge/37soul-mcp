import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ensureExclude, resolveExcludePath, ensureHandoffExclude, excludeStatus} from '../dist/local/git-exclude.js';

async function temp(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'git-exclude-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  return root;
}

test('resolveExcludePath handles a normal .git directory', async t => {
  const root = await temp(t);
  await mkdir(path.join(root, '.git', 'info'), {recursive: true});
  assert.equal(await resolveExcludePath(root), path.join(root, '.git', 'info', 'exclude'));
});

test('resolveExcludePath follows a worktree .git file and commondir', async t => {
  const root = await temp(t);
  const common = path.join(root, 'main', '.git');
  await mkdir(path.join(common, 'info'), {recursive: true});
  const worktreeGit = path.join(root, 'worktree-git');
  await mkdir(worktreeGit, {recursive: true});
  await writeFile(path.join(worktreeGit, 'commondir'), '../main/.git\n');
  await writeFile(path.join(root, '.git'), `gitdir: ${worktreeGit}\n`);
  assert.equal(await resolveExcludePath(root), path.join(common, 'info', 'exclude'));
});

test('resolveExcludePath refuses a .git pointer to a missing git dir', async t => {
  const root = await temp(t);
  await writeFile(path.join(root, '.git'), `gitdir: ${path.join(root, 'missing-gitdir')}\n`);
  assert.equal(await resolveExcludePath(root), null);
  await ensureHandoffExclude(root);
  await assert.rejects(stat(path.join(root, 'missing-gitdir')), {code: 'ENOENT'});
});

test('resolveExcludePath refuses a commondir that is not an existing directory', async t => {
  const root = await temp(t);
  const gitDir = path.join(root, 'worktree-git');
  await mkdir(gitDir, {recursive: true});
  await writeFile(path.join(gitDir, 'commondir'), '../missing-common\n');
  await writeFile(path.join(root, '.git'), `gitdir: ${gitDir}\n`);
  assert.equal(await resolveExcludePath(root), null);
  await ensureHandoffExclude(root);
  await assert.rejects(stat(path.join(root, 'missing-common', 'info')), {code: 'ENOENT'});
});

test('ensureHandoffExclude appends .37soul/ without a git subprocess and is idempotent', async t => {
  const root = await temp(t);
  await mkdir(path.join(root, '.git', 'info'), {recursive: true});
  const exclude = path.join(root, '.git', 'info', 'exclude');
  await writeFile(exclude, '# user entries\nnode_modules/\n');
  await ensureHandoffExclude(root);
  const once = await readFile(exclude, 'utf8');
  assert.match(once, /node_modules\//);
  assert.match(once, /^\.37soul\/$/m);
  await ensureHandoffExclude(root);
  assert.equal(await readFile(exclude, 'utf8'), once);
  assert.equal((await excludeStatus(root)).excluded, true);
});

test('ensureExclude keeps the legacy injected runGit contract', async t => {
  const root = await temp(t);
  const info = path.join(root, 'real-gitdir', 'info');
  await mkdir(info, {recursive: true});
  const exclude = path.join(info, 'exclude');
  await writeFile(exclude, '# user entries\n');
  await ensureExclude(root, async args => {
    assert.deepEqual(args, ['rev-parse', '--git-path', 'info/exclude']);
    return {code: 0, stdout: exclude, stderr: ''};
  });
  assert.match(await readFile(exclude, 'utf8'), /^\.37soul\/$/m);
});
