import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, chmod, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../dist/local/store.js';
import {startWriter} from '../dist/local/writer.js';
import {
  runHookCommand, renderSessionStartPointer, withTimeBox, POINTER_BUDGET_MARGIN_MS,
} from '../dist/hook.js';
import '../dist/extraction/scheduler.js';
import '../dist/sync/client.js';

async function fixture(t, {handoff, git = 'dir'} = {}) {
  const home = await mkdtemp(path.join(tmpdir(), 'work-handoff-hook-'));
  const root = path.join(home, '.37soul');
  const project = path.join(home, 'project');
  if (git === 'dir') await mkdir(path.join(project, '.git'), {recursive: true});
  if (handoff !== undefined) {
    await mkdir(path.join(project, '.37soul', 'handoffs'), {recursive: true});
    await writeFile(path.join(project, '.37soul', 'handoffs', 's.md'), handoff);
  }
  const store = await openStore(root, 'p1', {deviceId: 'dev'});
  await store.transact(d => {
    for (const uid of ['s', 't']) {
      d.souls[uid] = {soul_uid: uid, legacy_host_id: null, identity_revision: 1,
        identity: {name: uid === 's' ? 'Sophia' : 'Tina', description: '', character: 'Helpful.', greeting: ''}, state: 'active', origin: 'local'};
    }
    for (const [native, soul] of [['one', 's'], ['two', 't']]) {
      d.bindings[`p1\0dev\0claude-code\0${native}`] = {binding_uid: `binding-${native}`, session_ref: `ref-${native}`,
        profile_id: 'p1', device_id: 'dev', runtime_kind: 'claude-code', native_session_id: native,
        soul_uid: soul, revision: 1, state: 'bound'};
    }
  });
  await store.close();
  await writeFile(path.join(root, 'profiles/p1/device.json'), '{"device_id":"dev"}');
  await writeFile(path.join(root, 'config.json'), JSON.stringify({api_base_url: 'https://invalid.test', machine_id: 'm', tokens: {}, active_profile_id: 'p1'}));
  await writeFile(path.join(root, 'accounts.json'), JSON.stringify({anonymous: {profile_id: 'p1', cloud_issuer: null, default_soul_uid: null, soul_sync_mode: 'assets_only'}}));
  const writer = await startWriter(root);
  t.after(async () => { await writer.close(); await rm(home, {recursive: true, force: true}); });
  return {home, root, project};
}

async function sessionStart(home, project, sessionId = 'one') {
  const output = [], errors = [];
  const code = await runHookCommand({
    home, agentKind: 'claude-code', event: 'SessionStart',
    stdin: JSON.stringify({session_id: sessionId, cwd: project, hook_event_name: 'SessionStart', source: 'startup'}),
    fetch: async () => { throw new Error('foreground network forbidden'); },
    stdout: s => output.push(s), stderr: s => errors.push(s),
  });
  return {code, output, errors, context: output.map(s => JSON.parse(s).hookSpecificOutput.additionalContext).join('')};
}

test('SessionStart adds one pointer, never the full handoff', async t => {
  const {home, project} = await fixture(t, {handoff: '## Goal\nShip v2\n## Next\n1. Check Tina\n'});
  const result = await sessionStart(home, project);
  assert.equal(result.code, 0);
  assert.match(result.context, /\[37Soul work handoff\]/);
  assert.match(result.context, new RegExp(project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.ok(!result.context.includes('=== Work handoff'));
  assert.ok(!result.context.includes('Check Tina'));
  assert.ok(Buffer.byteLength(result.context) < 4096 + 600);
});

test('SessionStart still gives the path when the file does not exist yet', async t => {
  const {home, project} = await fixture(t);
  const result = await sessionStart(home, project);
  assert.match(result.context, /not created yet/);
});

test('no binding means no work handoff pointer', async t => {
  const {home, project} = await fixture(t, {handoff: '## Goal\nShip v2\n'});
  const result = await sessionStart(home, project, 'unbound');
  assert.ok(!result.context.includes('37Soul work handoff'));
});

test('another Soul never sees Sophia\'s handoff content', async t => {
  const {home, project} = await fixture(t, {handoff: '## Goal\nSOPHIA-ONLY\n'});
  const result = await sessionStart(home, project, 'two');
  assert.match(result.context, /37Soul work handoff/);
  assert.match(result.context, /[\\/]t\.md/);
  assert.ok(!result.context.includes('SOPHIA-ONLY'));
});

test('a repo without .git still gets a pointer and does not crash', async t => {
  const {home, project} = await fixture(t, {handoff: '## Goal\nShip v2\n', git: 'none'});
  const result = await sessionStart(home, project);
  assert.equal(result.code, 0);
  assert.match(result.context, /37Soul work handoff/);
});

test('the pointer is skipped when the remaining budget is below the margin', async t => {
  const {project} = await fixture(t);
  const pointer = await renderSessionStartPointer(project, 'one', POINTER_BUDGET_MARGIN_MS - 1);
  assert.equal(pointer, '');
  await assert.rejects(stat(path.join(project, '.37soul')), {code: 'ENOENT'});
});

test('the pointer is built and creates the directory when the budget allows it', async t => {
  const {project} = await fixture(t);
  const pointer = await renderSessionStartPointer(project, 'one', 5000);
  assert.match(pointer, /\[37Soul work handoff\]/);
  assert.match(pointer, /not created yet/);
  assert.equal((await stat(path.join(project, '.37soul', 'handoffs'))).mode & 0o777, 0o700);
});

test('the pointer work is time-boxed and never outlives its slice of the budget', async () => {
  assert.equal(await withTimeBox(5, new Promise(() => {}), 'fallback'), 'fallback');
  assert.equal(await withTimeBox(1000, Promise.resolve('done'), 'fallback'), 'done');
  assert.equal(
    await renderSessionStartPointer('unused-cwd', 'one', POINTER_BUDGET_MARGIN_MS + 20, async () => await new Promise(() => {})),
    '',
  );
});

test('a throwing pointer build is swallowed and keeps the pointer empty', async t => {
  const {project} = await fixture(t);
  assert.equal(await renderSessionStartPointer(project, 'one', 5000, async () => { throw new Error('boom'); }), '');
});

test('a read-only repo cannot fail the session', async t => {
  const {home, project} = await fixture(t, {handoff: '## Goal\nShip v2\n'});
  await chmod(project, 0o555);
  let result;
  try {
    result = await sessionStart(home, project);
  } finally {
    await chmod(project, 0o755).catch(() => {});
  }
  assert.equal(result.code, 0);
  assert.match(result.context, /37Soul work handoff/);
});
