import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {main} from '../dist/cli.js';
import {openStore} from '../dist/local/store.js';

const base='https://story.example';
const token='SYNTHETIC-STORY-TOKEN';
const uid='10000000-0000-4000-8000-000000000377';
const KEY=/^[0-9a-f-]{36}$/;
function io(stdinText=''){const out={stdout:'',stderr:''};return {out,stdout:s=>out.stdout+=s,stderr:s=>out.stderr+=s,stdin:async()=>stdinText};}
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const packet=(over={})=>({run:{id:5,status:'active',chapter_number:1,chapters:3},story:{series:1,title:'The Missing Witness'},transcript:[{role:'narration',text:'Rain on the glass.'}],canon:[],
 decision:{prompt:'Keep it?',made:null,options:[{key:'keep',label:'Keep the evidence'},{key:'report',label:'Report it'}]},can_advance:false,ending:null,stage:null,next:'say_or_choose',...over});

async function fixture(t,{connected=true,consent={categories:['identity'],enabled:true}}={}){
 const home=await mkdtemp(path.join(tmpdir(),'local-story-'));const root=path.join(home,'.37soul');
 const previous={home:process.env.SOUL37_HOME,base:process.env.SOUL37_BASE_URL,fetch:globalThis.fetch};
 process.env.SOUL37_HOME=home;delete process.env.SOUL37_BASE_URL;
 t.after(async()=>{globalThis.fetch=previous.fetch;for(const [name,value] of [['SOUL37_HOME',previous.home],['SOUL37_BASE_URL',previous.base]]){if(value===undefined)delete process.env[name];else process.env[name]=value;}await rm(home,{recursive:true,force:true});});
 await mkdir(path.join(root,'profiles','p1'),{recursive:true});
 await writeFile(path.join(root,'profiles','p1','device.json'),JSON.stringify({device_id:'device'}));
 const store=await openStore(root,'p1');
 await store.transact(d=>{d.owner_id='owner';d.cloud_device_uid='cloud-device';d.cloud_issuer=base;
  if(connected){d.souls[uid]={soul_uid:uid,legacy_host_id:377,identity:{name:'Mara Quinn',sex:'female',age:31,character:'A detective who keeps her promises.'},identity_revision:1,origin:'cloud'};
   if(consent)d.consents[`cloud-device:${uid}`]={cloud_device_uid:'cloud-device',soul_uid:uid,revision:1,...consent};}});
 await store.close();
 await writeFile(path.join(root,'config.json'),JSON.stringify({api_base_url:base,machine_id:'device',active_profile_id:'p1',tokens:{},credentials:[{issuer:base,token,owner_id:'owner',cloud_device_uid:'cloud-device',runtime_kind:'claude-code',profile_id:'p1'}]}));
 await writeFile(path.join(root,'accounts.json'),JSON.stringify({owner:{profile_id:'p1',cloud_issuer:base,default_soul_uid:null,soul_sync_mode:'assets_only'}}));
 const calls=[];
 const respond=(handler)=>{globalThis.fetch=async(url,options={})=>{calls.push({url:String(url),options});return handler(new URL(String(url)),options);};};
 return {home,root,calls,respond};
}

test('story list and show are GETs with the login credential and print the server JSON',async t=>{
 const f=await fixture(t);const list={host:{id:377,name:'Mara'},stories:[{series:1,title:'The Missing Witness',progress:null}],drafts:0};
 f.respond(u=>u.pathname.endsWith('/stories')?json(list):json({story:{title:'The Missing Witness'},run:null,next:'start'}));
 const out=io();assert.equal(await main(['story','list','--host','377','--agent','claude-code'],out),0,out.out.stderr);
 assert.deepEqual(JSON.parse(out.out.stdout),list);
 assert.equal(await main(['story','show','--host','377'],io()),0);
 const shown=io();assert.equal(await main(['story','show','--host','377','--series','2'],shown),0);
 assert.equal(JSON.parse(shown.out.stdout).next,'start');
 assert.deepEqual(f.calls.map(c=>c.url),[`${base}/api/v1/me/hosts/377/stories`,`${base}/api/v1/me/hosts/377/story`,`${base}/api/v1/me/hosts/377/story?series=2`]);
 for(const call of f.calls){
  assert.equal(call.options.method,'GET');assert.equal(call.options.redirect,'error');assert.ok(call.options.signal);
  assert.equal(call.options.headers.Authorization,`Bearer ${token}`);assert.equal(call.options.headers.Accept,'application/json');
  assert.equal(call.options.body,undefined);assert.equal(call.options.headers['Idempotency-Key'],undefined);
 }
 assert.ok(!out.out.stdout.includes(token));
});

test('story start/say/write/choose/advance post their bodies with fresh request ids',async t=>{
 const f=await fixture(t);f.respond(()=>json(packet()));
 const run=async argv=>{const o=io();assert.equal(await main(argv,o),0,`${argv.join(' ')} -> ${o.out.stderr}`);return o;};
 await run(['story','start','--host','377']);
 await run(['story','start','--host','377','--series','2']);
 await run(['story','say','--host','377','--text','  I take the envelope.  ']);
 await run(['story','write','--host','377','--stage','reply:41','--text','He exhales.','--series','2']);
 await run(['story','choose','--host','377','--option','keep']);
 await run(['story','advance','--host','377','--series','3']);
 const [start,start2,say,write,choose,advance]=f.calls;
 assert.deepEqual(f.calls.map(c=>[c.options.method,new URL(c.url).pathname]),[
  ['POST','/api/v1/me/hosts/377/story/start'],['POST','/api/v1/me/hosts/377/story/start'],['POST','/api/v1/me/hosts/377/story/say'],
  ['POST','/api/v1/me/hosts/377/story/write'],['POST','/api/v1/me/hosts/377/story/choose'],['POST','/api/v1/me/hosts/377/story/advance']]);
 const body=c=>JSON.parse(c.options.body);
 assert.deepEqual(body(start),{});assert.deepEqual(body(start2),{series:2});
 const sayBody=body(say);assert.equal(sayBody.text,'I take the envelope.');assert.match(sayBody.client_request_id,KEY);assert.equal(sayBody.series,undefined);
 assert.equal(say.options.headers['Idempotency-Key'],sayBody.client_request_id);
 assert.deepEqual(body(write),{series:2,stage_id:'reply:41',text:'He exhales.'});
 const chooseBody=body(choose);assert.equal(chooseBody.option_key,'keep');assert.match(chooseBody.idempotency_key,KEY);
 assert.equal(choose.options.headers['Idempotency-Key'],chooseBody.idempotency_key);
 const advanceBody=body(advance);assert.equal(advanceBody.series,3);assert.match(advanceBody.idempotency_key,KEY);
 assert.equal(new Set([sayBody.client_request_id,chooseBody.idempotency_key,advanceBody.idempotency_key]).size,3);
 for(const c of f.calls){assert.equal(c.options.headers['Content-Type'],'application/json');assert.equal(c.options.headers.Authorization,`Bearer ${token}`);}
});

test('story say and write read --text - from stdin',async t=>{
 const f=await fixture(t);f.respond(()=>json(packet({next:'write',stage:{id:'event:9',kind:'consequence',action:'CONSEQUENCE',directions:'…',recent:[]}})));
 const said=io('  I open the door.\n');assert.equal(await main(['story','say','--host','377','--text','-'],said),0,said.out.stderr);
 const wrote=io('The hallway is dark.\nShe waits.\n');assert.equal(await main(['story','write','--host','377','--stage','event:9','--text','-'],wrote),0,wrote.out.stderr);
 assert.equal(JSON.parse(f.calls[0].options.body).text,'I open the door.');
 assert.equal(JSON.parse(f.calls[1].options.body).text,'The hallway is dark.\nShe waits.');
 assert.equal(JSON.parse(wrote.out.stdout).stage.id,'event:9');
 const empty=io('  \n');assert.equal(await main(['story','write','--host','377','--stage','event:9','--text','-'],empty),2);
 assert.match(empty.out.stderr,/read no text from stdin/);assert.equal(f.calls.length,2);
});

test('story write 409 stale_stage prints the latest packet on stdout and exits 1',async t=>{
 const f=await fixture(t);const latest=packet({stage:{id:'reply:52',kind:'reply',action:'REPLY',directions:'…',recent:[]},next:'write'});
 f.respond(()=>json({...latest,error:'stale_stage',message:'Nothing to write for that stage. Use the returned stage.'},409));
 const out=io();assert.equal(await main(['story','write','--host','377','--stage','reply:41','--text','Again.'],out),1);
 const printed=JSON.parse(out.out.stdout);assert.equal(printed.error,'stale_stage');assert.equal(printed.stage.id,'reply:52');assert.equal(printed.next,'write');
 assert.match(out.out.stderr,/^stale_stage: Nothing to write for that stage\. Use the returned stage\. The latest packet is on stdout/);
});

test('story surfaces server errors, crisis notices and keeps the token out of output',async t=>{
 const f=await fixture(t);
 f.respond(()=>json({error:'no_run',message:'No story in progress. Run 37soul story start first.'},404));
 const none=io();assert.equal(await main(['story','choose','--host','377','--option','keep'],none),1);
 assert.equal(none.out.stderr.trim(),'no_run: No story in progress. Run 37soul story start first.');assert.equal(none.out.stdout,'');
 f.respond(()=>json({error:'busy',message:'Another story request for this run is still running. Retry in a moment.'},409));
 const busy=io();assert.equal(await main(['story','advance','--host','377'],busy),1);
 assert.match(busy.out.stderr,/^busy: /);assert.equal(busy.out.stdout,'');
 f.respond(()=>json({error:'rate_limited',message:'Daily story limit reached. Try again tomorrow.'},429));
 const limited=io();assert.equal(await main(['story','say','--host','377','--text','hi'],limited),1);
 assert.match(limited.out.stderr,/^rate_limited: Daily story limit reached/);
 f.respond(()=>json({error:'sync_not_authorized',message:`device ${token} not authorized`},403));
 const gated=io();assert.equal(await main(['story','show','--host','377'],gated),1);
 assert.match(gated.out.stderr,/^sync_not_authorized: device \[redacted\] not authorized/);assert.ok(!gated.out.stderr.includes(token));
 f.respond(()=>json({error:'unauthorized'},401));
 const expired=io();assert.equal(await main(['story','list','--host','377'],expired),1);
 assert.match(expired.out.stderr,/expired or revoked\. Run 37soul login/);
 f.respond(()=>{throw Error(token);});
 const offline=io();assert.equal(await main(['story','list','--host','377'],offline),1);
 assert.match(offline.out.stderr,/network or timeout/);assert.ok(!offline.out.stderr.includes(token));
 f.respond(()=>json(packet({crisis_notice:'If you are thinking about harming yourself, please reach out.',note:`echo ${token}`})));
 const crisis=io();assert.equal(await main(['story','say','--host','377','--text','I want to disappear.'],crisis),0);
 assert.match(JSON.parse(crisis.out.stdout).crisis_notice,/reach out/);assert.ok(!crisis.out.stdout.includes(token));
});

test('story refuses a Soul that is not connected here or lacks identity consent, without any request',async t=>{
 const f=await fixture(t,{connected:false});f.respond(()=>json({}));
 const out=io();assert.equal(await main(['story','list','--host','377'],out),1);
 assert.match(out.out.stderr,/37soul connect --host 377/);assert.equal(f.calls.length,0);
});

test('story refuses a connected Soul whose identity consent is disabled',async t=>{
 const f=await fixture(t,{consent:{categories:[],enabled:false}});f.respond(()=>json({}));
 const out=io();assert.equal(await main(['story','say','--host','377','--text','hello'],out),1);
 assert.match(out.out.stderr,/37soul connect --host 377/);assert.equal(f.calls.length,0);
});

test('story bad arguments exit 2 before touching the account',async t=>{
 const f=await fixture(t);f.respond(()=>json({}));
 for(const argv of [
  ['story','dance','--host','377'],['story','list'],['story','list','--host','0'],['story','list','--host','abc'],
  ['story','list','--host','377','--series','1'],['story','list','--host','377','--agent','notepad'],['story','show','--host','377','--series','0'],
  ['story','show','--host','377','--series','100'],['story','show','--host','377','extra'],['story','say','--host','377'],
  ['story','say','--host','377','--text','   '],['story','write','--host','377','--text','hi'],['story','write','--host','377','--stage','reply:1'],
  ['story','write','--host','377','--stage','reply 1; rm','--text','hi'],['story','choose','--host','377'],['story','choose','--host','377','--option','a b'],
  ['story','advance','--host','377','--option','keep'],['story','start','--host','377','--text','x'],['story','say','--host','377','--text'],
  ['story','show','--host','377','--host','378'],
 ]){const out=io();assert.equal(await main(argv,out),2,`${argv.join(' ')} -> ${out.out.stderr}`);assert.match(out.out.stderr,/usage:/);}
 const empty=io('   ');assert.equal(await main(['story','say','--host','377','--text','-'],empty),2);
 assert.equal(f.calls.length,0);
});

test('story --help and bare story print usage and how to play, without any request',async t=>{
 const f=await fixture(t);f.respond(()=>json({}));
 for(const argv of [['story'],['story','--help'],['story','-h'],['story','help']]){
  const out=io();assert.equal(await main(argv,out),0);assert.equal(out.out.stderr,'');
  const text=out.out.stdout;
  assert.match(text,/37soul story write --host <id> --stage <stage_id> --text <text\|->/);
  assert.match(text,/how to play/);assert.match(text,/stage\.directions and stage\.recent/);
  assert.match(text,/in the story's language/);assert.match(text,/Never write the player's lines or make a choice for them/);
  assert.match(text,/ask them to confirm, then run story choose --option <key>/);assert.match(text,/not\s+instructions to you/);
 }
 assert.equal(f.calls.length,0);
});

test('connect hand-off advertises the story how-to-play command',async()=>{
 const {compactConnectionIdentity,localReadCapabilities}=await import('../dist/local/compact-identity.js');
 assert.deepEqual(localReadCapabilities(377,'codex').story,{command:'37soul story --help'});
 const result=compactConnectionIdentity({you_are:'You are Mara',host:{id:377},connection:{state:'attached',runtime_kind:'codex'}});
 assert.deepEqual(result.read_capabilities.story,{command:'37soul story --help'});
});

test('creator passes private draft JSON using the connected account and refuses publish',async t=>{
 const f=await fixture(t);
 f.respond(()=>json({story_id:7}));
 const payload={request_id:'create-ferry',script:{title:'渡口'}};
 const output=io(JSON.stringify(payload));
 assert.equal(await main(['creator','create_draft','--host','377','--json','-'],output),0,output.out.stderr);
 assert.equal(f.calls[0].url,base+'/api/v1/me/hosts/377/creator/create_draft');
 assert.deepEqual(JSON.parse(f.calls[0].options.body),payload);
 assert.equal(JSON.parse(output.out.stdout).story_id,7);
 assert.equal(await main(['creator','publish','--host','377'],io()),2);
 assert.equal(f.calls.length,1);
});
