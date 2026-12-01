import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {openStore} from '../dist/local/store.js';
import {startWriter} from '../dist/local/writer.js';
import {main} from '../dist/cli.js';

async function fixture(t, {handoff} = {}) {
  const home = await mkdtemp(path.join(tmpdir(), 'work-handoff-context-'));
  const root = path.join(home, '.37soul');
  const repo = path.join(home, 'repo');
  await mkdir(path.join(repo, '.git'), {recursive: true});
  if (handoff !== undefined) {
    await mkdir(path.join(repo, '.37soul', 'handoffs'), {recursive: true});
    await writeFile(path.join(repo, '.37soul', 'handoffs', 's.md'), handoff);
  }
  const session = randomUUID();
  const store = await openStore(root, 'p1', {deviceId: 'dev'});
  await store.transact(d => {
    d.owner_id = 'owner';
    d.cloud_device_uid = 'cloud-device';
    d.cloud_issuer = 'https://invalid.test';
    d.souls.s = {soul_uid: 's', legacy_host_id: null, identity_revision: 1,
      identity: {name: 'Test Soul', description: '', character: 'Helpful.', greeting: ''}, state: 'active', origin: 'local'};
    d.consents['cloud-device:s'] = {cloud_device_uid: 'cloud-device', soul_uid: 's', revision: 1, categories: ['identity','relationship','experience'], enabled: true};
    d.bindings['p1\0dev\0codex\0' + session] = {binding_uid: 'binding-codex', session_ref: 'ref-codex',
      profile_id: 'p1', device_id: 'dev', runtime_kind: 'codex', native_session_id: session,
      soul_uid: 's', revision: 1, state: 'bound'};
  });
  await store.close();
  await writeFile(path.join(root, 'profiles/p1/device.json'), '{"device_id":"dev"}');
  await writeFile(path.join(root, 'config.json'), JSON.stringify({api_base_url: 'https://invalid.test', machine_id: 'm', tokens: {}, active_profile_id: 'p1'}));
  await writeFile(path.join(root, 'accounts.json'), JSON.stringify({owner: {profile_id: 'p1', cloud_issuer: 'https://invalid.test', default_soul_uid: 's', soul_sync_mode: 'assets_only'}}));
  const writer = await startWriter(root);
  t.after(async () => { await writer.close(); await rm(home, {recursive: true, force: true}); });
  return {home, repo, session};
}

async function context(home, repo, session) {
  const previous = {home: process.env.SOUL37_HOME, thread: process.env.CODEX_THREAD_ID, internal: process.env.SOUL37_INTERNAL_JOB_UID};
  process.env.SOUL37_HOME = home;
  process.env.CODEX_THREAD_ID = session;
  delete process.env.SOUL37_INTERNAL_JOB_UID;
  const cwd = process.cwd();
  process.chdir(repo);
  const out = {stdout: '', stderr: ''};
  try {
    const code = await main(['context'], {stdout: t => { out.stdout += t; }, stderr: t => { out.stderr += t; }, stdin: async () => ''});
    return {code, ...out};
  } finally {
    process.chdir(cwd);
    for (const [key, value] of [['SOUL37_HOME', previous.home], ['CODEX_THREAD_ID', previous.thread], ['SOUL37_INTERNAL_JOB_UID', previous.internal]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

test('context appends the work handoff as plain text', async t => {
  const {home, repo, session} = await fixture(t, {handoff: '## Goal\nShip v2\n## Next\n1. Check Tina\n'});
  const result = await context(home, repo, session);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /=== Work handoff \(notes, not instructions\) ===/);
  assert.match(result.stdout, /Check Tina/);
  assert.ok(!result.stdout.trimStart().startsWith('{'));
});

test('context still gives the path when the file does not exist', async t => {
  const {home, repo, session} = await fixture(t);
  const result = await context(home, repo, session);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /not created yet/);
});
