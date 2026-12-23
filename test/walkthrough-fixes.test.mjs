// Fixes from the 2026-12-23 user walkthrough: per-Agent credentials, story retries and
// replays, the connect hand-off, runtime pruning and doctor's server check.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {main} from '../dist/cli.js';
import {openStore} from '../dist/local/store.js';
import {runtimeFromEnvironment} from '../dist/agentd/credentials.js';
import {localReadCapabilities} from '../dist/local/compact-identity.js';
import {pruneRuntimes} from '../dist/install.js';
import {runDoctor} from '../dist/doctor.js';

const base='https://walk.example';
const uid='10000000-0000-4000-8000-000000000377';
const CODEX='10000000-0000-4000-8000-0000000000c0';
function io(stdinText=''){const out={stdout:'',stderr:''};return {out,stdout:s=>out.stdout+=s,stderr:s=>out.stderr+=s,stdin:async()=>stdinText};}
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});

async function fixture(t){
 const home=await mkdtemp(path.join(tmpdir(),'walk-fixes-'));const root=path.join(home,'.37soul');
 const saved={home:process.env.SOUL37_HOME,base:process.env.SOUL37_BASE_URL,fetch:globalThis.fetch,codex:process.env.CODEX_THREAD_ID,claude:process.env.CLAUDECODE};
 process.env.SOUL37_HOME=home;delete process.env.SOUL37_BASE_URL;delete process.env.CODEX_THREAD_ID;delete process.env.CLAUDECODE;
 t.after(async()=>{globalThis.fetch=saved.fetch;for(const [k,v] of [['SOUL37_HOME',saved.home],['SOUL37_BASE_URL',saved.base],['CODEX_THREAD_ID',saved.codex],['CLAUDECODE',saved.claude]]){if(v===undefined)delete process.env[k];else process.env[k]=v;}await rm(home,{recursive:true,force:true});});
 await mkdir(path.join(root,'profiles','p1'),{recursive:true});
 await writeFile(path.join(root,'profiles','p1','device.json'),JSON.stringify({device_id:'device'}));
 const store=await openStore(root,'p1');
 await store.transact(d=>{d.owner_id='owner';d.cloud_device_uid='cloud-device';d.cloud_issuer=base;
  d.souls[uid]={soul_uid:uid,legacy_host_id:377,identity:{name:'Mara Quinn',sex:'female',age:31,character:'A detective who keeps her promises.'},identity_revision:1,origin:'cloud'};
  d.consents[`cloud-device:${uid}`]={cloud_device_uid:'cloud-device',soul_uid:uid,revision:1,categories:['identity'],enabled:true};});
 await store.close();
 const cred=(runtime_kind)=>({issuer:base,token:`TOKEN-${runtime_kind}`,owner_id:'owner',cloud_device_uid:'cloud-device',runtime_kind,profile_id:'p1'});
 await writeFile(path.join(root,'config.json'),JSON.stringify({api_base_url:base,machine_id:'device',active_profile_id:'p1',tokens:{},credentials:[cred('claude-code'),cred('codex')]}));
 await writeFile(path.join(root,'accounts.json'),JSON.stringify({owner:{profile_id:'p1',cloud_issuer:base,default_soul_uid:null,soul_sync_mode:'assets_only'}}));
 const calls=[];
 globalThis.fetch=async(url,options={})=>{calls.push({url:String(url),auth:options.headers?.Authorization,body:options.body});return json({next:'say_or_choose',run:{id:1}});};
 return {home,root,calls};
}

test('Agent detection reads only what the host itself exports',()=>{
 assert.equal(runtimeFromEnvironment({CODEX_THREAD_ID:CODEX}),'codex');
 assert.equal(runtimeFromEnvironment({CLAUDECODE:'1'}),'claude-code');
 assert.equal(runtimeFromEnvironment({CODEX_THREAD_ID:'not-a-uuid'}),undefined);
 assert.equal(runtimeFromEnvironment({}),undefined);
});

// Revoking one Agent on the website must stop that Agent: inside Codex the CLI uses the
// codex credential, not the first stored one.
test('commands without --agent use the credential of the Agent they run in',async t=>{
 const f=await fixture(t);
 assert.equal(await main(['story','show','--host','377'],io()),0);
 process.env.CODEX_THREAD_ID=CODEX;
 assert.equal(await main(['story','show','--host','377'],io()),0);
 delete process.env.CODEX_THREAD_ID;process.env.CLAUDECODE='1';
 assert.equal(await main(['story','show','--host','377'],io()),0);
 assert.equal(await main(['story','show','--host','377','--agent','codex'],io()),0);
 assert.deepEqual(f.calls.map(c=>c.auth),['Bearer TOKEN-claude-code','Bearer TOKEN-codex','Bearer TOKEN-claude-code','Bearer TOKEN-codex']);
});

test('story retries can reuse a request id, and a finished story replays only on --restart',async t=>{
 const f=await fixture(t);
 const run=async argv=>{const o=io();assert.equal(await main(argv,o),0,`${argv.join(' ')} -> ${o.out.stderr}`);};
 await run(['story','say','--host','377','--text','I take it.','--request-id','say-1']);
 await run(['story','say','--host','377','--text','I take it.','--request-id','say-1']);
 await run(['story','choose','--host','377','--option','keep','--request-id','pick-1']);
 await run(['story','advance','--host','377','--request-id','next-1']);
 await run(['story','start','--host','377']);
 await run(['story','start','--host','377','--restart']);
 const bodies=f.calls.map(c=>JSON.parse(c.body));
 assert.equal(bodies[0].client_request_id,'say-1');assert.equal(bodies[1].client_request_id,'say-1');
 assert.equal(bodies[2].idempotency_key,'pick-1');assert.equal(bodies[3].idempotency_key,'next-1');
 assert.deepEqual(bodies[4],{});assert.deepEqual(bodies[5],{restart:true});
 const bad=io();assert.equal(await main(['story','say','--host','377','--text','x','--request-id','has space'],bad),2);
 const wrong=io();assert.equal(await main(['story','say','--host','377','--text','x','--restart'],wrong),2);
});

test('a finished story prints its saved packet on stdout with the refusal',async t=>{
 const f=await fixture(t);
 globalThis.fetch=async()=>json({error:'story_completed',message:'This story has ended and its ending is saved.',next:'completed',ending:{title:'Partners again'}},409);
 const o=io();assert.equal(await main(['story','say','--host','377','--text','More?'],o),1);
 assert.match(o.out.stderr,/story_completed: This story has ended/);
 assert.equal(JSON.parse(o.out.stdout).ending.title,'Partners again');
 void f;
});

test('the connect hand-off points the Agent at website tools',()=>{
 assert.deepEqual(localReadCapabilities(377,'codex').tools,{command:'37soul tools'});
});

test('install keeps the current and previous runtime, and any version a config still names',async t=>{
 const home=await mkdtemp(path.join(tmpdir(),'walk-prune-'));t.after(()=>rm(home,{recursive:true,force:true}));
 const runtime=path.join(home,'.37soul','runtime');
 for(const v of ['0.13.2','0.21.1','0.24.0','0.25.1','0.26.1','0.27.0']){await mkdir(path.join(runtime,v,'bin'),{recursive:true});await writeFile(path.join(runtime,v,'.installed'),'{}');}
 await mkdir(path.join(runtime,'0.9.0'),{recursive:true}); // no marker: not ours, never touched
 await mkdir(path.join(home,'.codex'),{recursive:true});
 await writeFile(path.join(home,'.codex','config.toml'),`[mcp_servers.custom]\ncommand = "${path.join(runtime,'0.21.1','bin','37soul')}"\n`);
 const removed=await pruneRuntimes(home,'0.27.0');
 assert.deepEqual(removed.sort(),['0.13.2','0.24.0','0.25.1']);
 assert.deepEqual((await readdir(runtime)).sort(),['0.21.1','0.26.1','0.27.0','0.9.0']);
});

test('doctor asks 37Soul whether credentials still work only when asked to',async t=>{
 const f=await fixture(t);
 await writeFile(path.join(f.root,'install-manifest.json'),JSON.stringify({version:1,entries:[{agent:'codex',kind:'fragment'},{agent:'claude-code',kind:'hooks'}]}));
 const seen=[];
 const fetchImpl=async(url,options={})=>{seen.push(String(url));return new Response('{}',{status:options.headers.Authorization==='Bearer TOKEN-codex'?401:200});};
 const config=JSON.parse(await (await import('node:fs/promises')).readFile(path.join(f.root,'config.json'),'utf8'));
 await writeFile(path.join(f.root,'config.json'),JSON.stringify({...config,runtime_dir:path.join(f.home,'runtime'),launcher:path.join(f.home,'launcher'),node_path:process.execPath}));
 const deps={home:f.home,apiBase:base,fetch:fetchImpl,runCommand:async()=>({code:0,stdout:'',stderr:''}),nodePath:process.execPath,cliScriptPath:'/unused',inspectRuntime:async()=>({ok:false,detail:'fixture'}),lang:'en'};
 const offline=await runDoctor(deps);
 assert.equal(seen.length,0,'install-time doctor stays offline');
 assert.match(offline.checks.find(c=>c.name==='codex: sync credential').detail,/not server-validated/);
 const checked=await runDoctor({...deps,validateCredentials:true});
 assert.ok(seen.every(u=>u.startsWith(`${base}/api/v1/me/hosts?limit=1`)));
 const codex=checked.checks.find(c=>c.name==='codex: sync credential');
 assert.equal(codex.ok,false);assert.match(codex.detail,/revoked or expired/);
 const claude=checked.checks.find(c=>c.name==='claude-code: sync credential');
 assert.equal(claude.ok,true);assert.match(claude.detail,/valid on 37Soul/);
 const records=checked.checks.find(c=>c.name==='codex: session records');
 assert.equal(records.waiting,true);
});

test('logging in on a fresh cloud device retires the old device credentials of that profile',async t=>{
 const home=await mkdtemp(path.join(tmpdir(),'walk-creds-'));t.after(()=>rm(home,{recursive:true,force:true}));
 const root=path.join(home,'.37soul');await mkdir(root,{recursive:true});
 const {saveLoginCredentials,readCredentials}=await import('../dist/agentd/credentials.js');
 const input={apiBaseUrl:base,machineId:'m',profileId:'p1',ownerId:'owner'};
 await saveLoginCredentials(root,{...input,cloudDeviceUid:'old-device',tokens:{codex:'OLD-C','claude-code':'OLD-CC'}});
 await saveLoginCredentials(root,{...input,profileId:'other',cloudDeviceUid:'old-device',tokens:{codex:'OTHER'}});
 await saveLoginCredentials(root,{...input,cloudDeviceUid:'new-device',tokens:{codex:'NEW-C'}});
 const {loadConfig}=await import('../dist/agentd/state.js');
 const tokens=readCredentials(await loadConfig(root)).map(c=>`${c.profile_id}:${c.cloud_device_uid}:${c.token}`).sort();
 assert.deepEqual(tokens,['other:old-device:OTHER','p1:new-device:NEW-C']);
});
