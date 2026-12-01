import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {runDoctor} from '../dist/doctor.js';
import {saveConfig} from '../dist/agentd/state.js';
import {openStore} from '../dist/local/store.js';

test('doctor enumerates handoff files, names, stale and orphans', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'work-handoff-doctor-'));
  const root = path.join(home, '.37soul');
  const repo = path.join(home, 'repo');
  try {
    await mkdir(path.join(repo, '.git', 'info'), {recursive: true});
    await mkdir(path.join(repo, '.37soul', 'handoffs'), {recursive: true});
    await writeFile(path.join(repo, '.37soul', 'handoffs', 'sophia.md'), '## Goal\nShip v2\n');
    await writeFile(path.join(repo, '.37soul', 'handoffs', 'orphan.md'), '## Goal\nOld\n');
    const old = new Date(Date.now() - 25 * 3600_000);
    await utimes(path.join(repo, '.37soul', 'handoffs', 'sophia.md'), old, old);
    await saveConfig(root, {api_base_url: 'https://37soul.com', machine_id: 'm', tokens: {}});
    await mkdir(path.join(root, 'profiles', 'p1'), {recursive: true});
    await writeFile(path.join(root, 'profiles/p1/device.json'), '{"device_id":"dev"}');
    const store = await openStore(root, 'p1', {deviceId: 'dev'});
    await store.transact(d => {
      d.souls.sophia = {soul_uid: 'sophia', legacy_host_id: null, identity_revision: 1,
        identity: {name: 'Sophia', description: '', character: '', greeting: ''}, state: 'active'};
    });
    await store.close();
    await writeFile(path.join(root, 'accounts.json'), JSON.stringify({anonymous: {profile_id: 'p1', cloud_issuer: null, default_soul_uid: null, soul_sync_mode: 'assets_only'}}));
    const report = await runDoctor({
      home, apiBase: 'https://37soul.com', fetch: async () => { throw new Error('no network'); },
      runCommand: async () => ({code: 0, stdout: '', stderr: ''}), nodePath: process.execPath,
      cliScriptPath: '/unused', inspectRuntime: async () => ({ok: false, detail: 'fixture'}), lang: 'en', cwd: repo,
    });
    const check = report.checks.find(c => c.name === 'work handoff');
    assert.ok(check);
    assert.match(check.detail, /Sophia/);
    assert.match(check.detail, /orphan/);
    assert.match(check.detail, /stale/);

    const sub = path.join(repo, 'sub');
    await mkdir(sub, {recursive: true});
    const nested = await runDoctor({
      home, apiBase: 'https://37soul.com', fetch: async () => { throw new Error('no network'); },
      runCommand: async () => ({code: 0, stdout: '', stderr: ''}), nodePath: process.execPath,
      cliScriptPath: '/unused', inspectRuntime: async () => ({ok: false, detail: 'fixture'}), lang: 'en', cwd: sub,
    });
    const nestedCheck = nested.checks.find(c => c.name === 'work handoff');
    assert.ok(nestedCheck);
    assert.match(nestedCheck.detail, /Sophia/, 'doctor must walk up from a subdirectory to the repo root');
    assert.doesNotMatch(nestedCheck.detail, /none yet/);
    assert.doesNotMatch(nestedCheck.detail, /not a git repository/);
  } finally {
    await rm(home, {recursive: true, force: true});
  }
});

test('doctor reports none yet and not a git repository for an empty repo', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'work-handoff-doctor-empty-'));
  const root = path.join(home, '.37soul');
  const repo = path.join(home, 'empty');
  try {
    await mkdir(repo, {recursive: true});
    await saveConfig(root, {api_base_url: 'https://37soul.com', machine_id: 'm', tokens: {}});
    const report = await runDoctor({
      home, apiBase: 'https://37soul.com', fetch: async () => { throw new Error('no network'); },
      runCommand: async () => ({code: 0, stdout: '', stderr: ''}), nodePath: process.execPath,
      cliScriptPath: '/unused', inspectRuntime: async () => ({ok: false, detail: 'fixture'}), lang: 'en', cwd: repo,
    });
    const check = report.checks.find(c => c.name === 'work handoff');
    assert.ok(check);
    assert.match(check.detail, /none yet/);
    assert.match(check.detail, /not a git repository/);
  } finally {
    await rm(home, {recursive: true, force: true});
  }
});
