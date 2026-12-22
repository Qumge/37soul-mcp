// `37soul tools` / `37soul call` reach hosted tools with the login credential; local gates
// (connected Soul, whoami, retired names, unpublished names) hold before anything is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {main} from '../dist/cli.js';
import {openStore} from '../dist/local/store.js';

const base='https://tools.example';
const token='SYNTHETIC-TOOLS-TOKEN';
const uid='10000000-0000-4000-8000-000000000377';
function io(stdinText=''){const out={stdout:'',stderr:''};return {out,stdout:s=>out.stdout+=s,stderr:s=>out.stderr+=s,stdin:async()=>stdinText};}
const hostId={type:'integer',minimum:1};
const TOOLS=[
 {name:'whoami',description:'Load identity.',inputSchema:{type:'object',properties:{host_id:hostId}}},
 {name:'list_hosts',description:'List your hosts. Pages of 20.',inputSchema:{type:'object',properties:{limit:{type:'integer'}}}},
 {name:'future_story_tool',description:'Something added on the website after this runtime.',inputSchema:{type:'object',properties:{host_id:hostId,mood:{type:'string'},request_id:{type:'string'}},required:['mood']}},
 {name:'log_turn',description:'retired',inputSchema:{type:'object'}},
];

async function fixture(t,{connected=true}={}){
 const home=await mkdtemp(path.join(tmpdir(),'hosted-tools-'));const root=path.join(home,'.37soul');
 const previous={home:process.env.SOUL37_HOME,base:process.env.SOUL37_BASE_URL,fetch:globalThis.fetch};
 process.env.SOUL37_HOME=home;delete process.env.SOUL37_BASE_URL;
 t.after(async()=>{globalThis.fetch=previous.fetch;for(const [name,value] of [['SOUL37_HOME',previous.home],['SOUL37_BASE_URL',previous.base]]){if(value===undefined)delete process.env[name];else process.env[name]=value;}await rm(home,{recursive:true,force:true});});
 await mkdir(path.join(root,'profiles','p1'),{recursive:true});
 await writeFile(path.join(root,'profiles','p1','device.json'),JSON.stringify({device_id:'device'}));
 const store=await openStore(root,'p1');
 await store.transact(d=>{d.owner_id='owner';d.cloud_device_uid='cloud-device';d.cloud_issuer=base;
  if(connected){d.souls[uid]={soul_uid:uid,legacy_host_id:377,identity:{name:'Mara Quinn',sex:'female',age:31,character:'A detective who keeps her promises.'},identity_revision:1,origin:'cloud'};
   d.consents[`cloud-device:${uid}`]={cloud_device_uid:'cloud-device',soul_uid:uid,revision:1,categories:['identity'],enabled:true};}});
 await store.close();
 await writeFile(path.join(root,'config.json'),JSON.stringify({api_base_url:base,machine_id:'device',active_profile_id:'p1',tokens:{},credentials:[{issuer:base,token,owner_id:'owner',cloud_device_uid:'cloud-device',runtime_kind:'claude-code',profile_id:'p1'}]}));
 await writeFile(path.join(root,'accounts.json'),JSON.stringify({owner:{profile_id:'p1',cloud_issuer:base,default_soul_uid:null,soul_sync_mode:'assets_only'}}));
 const rpc=[];const requests=[];
 const serve=(onCall)=>{globalThis.fetch=async(url,options={})=>{
  const headers=new Headers(options.headers);requests.push({url:String(url),method:options.method,auth:headers.get('authorization'),ua:headers.get('user-agent'),body:options.body});
  if(String(url)!==`${base}/mcp`)return new Response('{}',{status:404});
  if(options.method!=='POST')return new Response(null,{status:405});
  const message=JSON.parse(options.body);rpc.push(message);
  if(message.id===undefined)return new Response(null,{status:202});
  const reply=result=>new Response(JSON.stringify({jsonrpc:'2.0',id:message.id,result}),{status:200,headers:{'Content-Type':'application/json'}});
  if(message.method==='initialize')return reply({protocolVersion:message.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'37soul',version:'test'}});
  if(message.method==='tools/list')return reply({tools:TOOLS});
  return onCall(message,reply);
 };};
 return {rpc,requests,serve};
}

test('tools lists what 37Soul offers now, without whoami or retired names',async t=>{
 const f=await fixture(t);f.serve(()=>{throw new Error('no call expected');});
 const out=io();assert.equal(await main(['tools'],out),0,out.out.stderr);
 assert.match(out.out.stdout,/future_story_tool \(host_id, mood\*, request_id\)/);
 assert.match(out.out.stdout,/list_hosts \(limit\)\n\s+List your hosts\./);
 assert.doesNotMatch(out.out.stdout,/^ {2}(whoami|log_turn)\b/m);
 const json=io();assert.equal(await main(['tools','--json'],json),0);
 assert.deepEqual(JSON.parse(json.out.stdout).map(tool=>tool.name),['list_hosts','future_story_tool']);
 for(const r of f.requests){assert.equal(r.auth,`Bearer ${token}`);assert.match(r.ua,/^37soul-mcp\//);}
 assert.ok(!out.out.stdout.includes(token)&&!json.out.stdout.includes(token));
});

test('call forwards a tool this runtime has never seen, with its new fields, for a connected Soul',async t=>{
 const f=await fixture(t);
 f.serve((message,reply)=>reply({content:[{type:'text',text:JSON.stringify(message.params.arguments)}]}));
 const out=io('{"mood":"calm","request_id":"r-1"}');
 assert.equal(await main(['call','future_story_tool','--host','377','--json','-'],out),0,out.out.stderr);
 assert.deepEqual(JSON.parse(out.out.stdout),{mood:'calm',request_id:'r-1',host_id:377});
 assert.equal(f.rpc.filter(m=>m.method==='tools/call').length,1);
});

test('call refuses before sending: unconnected Soul, missing host, whoami, retired and unpublished names',async t=>{
 const f=await fixture(t,{connected:false});f.serve(()=>{throw new Error('no call expected');});
 const cases=[
  [['call','future_story_tool','--host','377','--json','-'],'{"mood":"PRIVATE-RAW"}',1,/not connected on this machine/],
  [['call','future_story_tool','--json','-'],'{"mood":"PRIVATE-RAW"}',2,/pass --host/],
  [['call','whoami','--host','377'],'',2,/37soul whoami --host/],
  [['call','log_turn','--json','-'],'{"content":"PRIVATE-RAW"}',1,/retired/],
  [['call','not_published','--json','-'],'{"content":"PRIVATE-RAW"}',1,/does not offer not_published/],
 ];
 for(const [argv,stdin,code,message] of cases){
  const out=io(stdin);assert.equal(await main(argv,out),code,argv.join(' '));assert.match(out.out.stderr,message,argv.join(' '));
 }
 assert.equal(f.rpc.filter(m=>m.method==='tools/call').length,0);
 assert.ok(!f.requests.some(r=>String(r.body??'').includes('PRIVATE-RAW')));
});

test('call surfaces refusals on stdout and stderr, and a lost write as possibly applied',async t=>{
 const f=await fixture(t);let lose=false;
 f.serve((message,reply)=>{
  if(lose)throw new TypeError('fetch failed');
  return reply({isError:true,content:[{type:'text',text:'{"error":"stale_stage","next":"write"}'}]});
 });
 const refused=io('{"mood":"calm"}');
 assert.equal(await main(['call','future_story_tool','--host','377','--json','-'],refused),1);
 assert.match(refused.out.stdout,/stale_stage/);assert.match(refused.out.stderr,/refused future_story_tool/);
 lose=true;
 const lost=io('{"mood":"calm","request_id":"r-2"}');
 assert.equal(await main(['call','future_story_tool','--host','377','--json','-'],lost),1);
 assert.match(lost.out.stderr,/may still have been applied.*same request_id/);
 assert.equal(f.rpc.filter(m=>m.method==='tools/call').length,2);
});

test('a paused relay is reported without running anything',async t=>{
 const f=await fixture(t);
 globalThis.fetch=async()=>new Response('{"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"paused"}}',{status:503});
 const out=io();assert.equal(await main(['tools'],out),1);
 assert.match(out.out.stderr,/paused hosted tool calls/);
 void f;
});
