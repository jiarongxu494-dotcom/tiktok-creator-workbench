'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8').replace(/\r\n/g,'\n');
function source(start,end){return html.slice(html.indexOf(start),html.indexOf(end,html.indexOf(start))+end.length);}
function environment(fetch){const context=vm.createContext({crypto,structuredClone,AbortSignal,setTimeout,URL,Event,fetch,location:{origin:'https://tiktok-creator-workbench-web.vercel.app'},navigator:{}});
 const coreStart=html.indexOf('(function(root, factory)'),coreEnd=html.indexOf('return {DAILY,FOLLOW',coreStart),end=html.indexOf('});',coreEnd);
 if(coreStart<0||coreEnd<0)throw Error('Core bundle marker missing');vm.runInContext(html.slice(coreStart,end+3),context);
 context.CreatorWorkflows={activeAudit:r=>['合格','暂定','备用产品'].includes(r.audit||'合格')};
 if(!context.CreatorWebFeishu){const begin=html.indexOf('(function(root){\n \'use strict\';\n const C=root.CreatorCore,NUM');vm.runInContext(html.slice(begin,html.indexOf('})(globalThis);',begin)+16),context);}
 const data=new Map(),D={get:async(s,id)=>data.get(s+'/'+id)||null,put:async(s,v)=>{data.set(s+'/'+v.id,structuredClone(v));},list:async(s)=>data.get(s)||[]};
 return {context,D,data,adapter:context.CreatorWebFeishu(D),logic:context.CreatorFeishuLogic};}
const json=v=>JSON.parse(JSON.stringify(v));
const nativeFields=[['id','红人ID',1],['status','状态',3],['note','备注',1],['bd','BD',1],['received','收货日期',5],['video','发视频日期',5],['gmv','GMV',2],['name','达人昵称',1]].map(([field_id,field_name,type])=>({field_id,field_name,type,property:{options:[{id:'option',name:'已申样'}]}}));
const mapping=Object.fromEntries(nativeFields.map(f=>[f.field_name,f.field_id]));
const row={id:'local',handle:'example',status:'已申样',audit:'合格',name:'New Name',myBD:'New BD',receivedDate:'2026-12-01',videoDate:'2026-12-02',gmv:0,note:'新备注',targets:[],match:{}};
const cloud=[{record_id:'rec1',fields:{'红人ID':[{text:'example',type:'text'}],'状态':'已收货','BD':'Original BD','收货日期':1760000000000,'发视频日期':1770000000000,'备注':'旧备注','GMV':42}}];

test('sync planning preserves protected values, merges notes and writes numeric zero',()=>{
 const {logic}=environment(),p=logic.planRows([row],{mapping},nativeFields.map(logic.normalize),cloud),record=p.updates[0].fields;
 assert.equal(record['状态'],undefined);assert.equal(record['BD'],undefined);assert.equal(record['收货日期'],undefined);assert.equal(record['发视频日期'],undefined);assert.equal(record['GMV'],0);assert.equal(record['备注'],'旧备注；新备注');assert.equal(p.creates.length,0);
});
test('duplicate IDs, duplicate maps and multiple targets into single select stop preview',()=>{
 const {logic}=environment(),fields=nativeFields.map(logic.normalize);assert.throws(()=>logic.planRows([row],{mapping},fields,[...cloud,...cloud]),/重复/);
 assert.throws(()=>logic.planRows([row,row],{mapping},fields,[]),/重复/);assert.throws(()=>logic.planRows([],{mapping:{...mapping,'达人昵称':'id'}},fields,[]),/只能对应一次/);
 const f=logic.normalize({field_id:'product',field_name:'产品名称',type:3,property:{options:[]}});assert.throws(()=>logic.planRows([{...row,targets:[{product:'A'},{product:'B'}]}],{mapping:{...mapping,'产品名称':'product'}},[...fields,f],[]),/单选/);
});
function fakeApi(overrides={}){const calls=[];let remote=json(cloud);return {calls,setRemote:r=>remote=r,fetch:async(_url,opts)=>{
 const b=JSON.parse(opts.body);calls.push(b);let result=overrides[b.action]?await overrides[b.action](b):b.action==='account'?{authenticated:true,openId:'owner',name:'Example'}:b.action==='resolve'?{token:'app',tableId:'tbl'}:b.action==='tables'?{items:[{table_id:'tbl',name:'Library'}]}:b.action==='fields'?{items:nativeFields}:b.action==='records'?{items:remote,has_more:false}:{};
 return {ok:true,json:async()=>({ok:true,result})};}};}
async function prepare(env){const info=await env.adapter.feishu('inspect',{url:'https://example.feishu.cn/base/app?table=tbl'});await env.adapter.feishu('save',{mapping,url:info.url,tableId:info.tableId});env.data.set('personal',[row]);return env.adapter.feishu('preview');}
test('preview is read-only, remote edits block execution and existing AI judgments stay untouched',async()=>{
 const network=fakeApi(),e=environment(network.fetch),p=await prepare(e);assert.equal(network.calls.filter(c=>['write','options'].includes(c.action)).length,0);
 network.setRemote([{...cloud[0],fields:{...cloud[0].fields,备注:'manual change'}}]);await assert.rejects(e.adapter.feishu('execute',{token:p.token}),/预览后已更新/);assert.equal(network.calls.filter(c=>c.action==='write').length,0);assert.deepEqual(e.data.get('personal'),[row]);
});
test('failed writes are never automatically retried; a new preview is required',async()=>{
 const network=fakeApi({write:()=>{throw Error('network interruption');}}),e=environment(network.fetch),p=await prepare(e);await assert.rejects(e.adapter.feishu('execute',{token:p.token}),/未确认/);assert.equal(network.calls.filter(c=>c.action==='write').length,1);await assert.rejects(e.adapter.feishu('execute',{token:p.token}),/预览已失效/);
});
test('master reads selected sheet in complete pages and tolerates absent revisions',async()=>{
 const network=fakeApi({'resolve':()=>({token:'sheetToken',sheetId:'sheetA'}),'sheet-info':()=>({sheets:[{sheet_id:'sheetA',title:'总表',grid_properties:{row_count:201,column_count:2}}]}),'values':b=>({valueRange:{values:Array.from({length:b.end-b.start+1},(_,i)=>b.start+i===1?['红人ID','状态']:['sample'+(b.start+i),'已申样'])}})});
 const e=environment(network.fetch),{jobId}=await e.adapter.master('start',{url:'https://example.feishu.cn/sheets/sheetToken?sheet=sheetA'});let status;for(let i=0;i<30;i++){status=await e.adapter.master('status',{jobId});if(status.state!=='reading')break;await new Promise(r=>setTimeout(r,5));}
 assert.equal(status.state,'ready');const result=await e.adapter.master('result',{jobId});assert.equal(result.matrix.length,201);assert.deepEqual(json(result.matrix[0]),['红人ID','状态']);assert.deepEqual(network.calls.filter(c=>c.action==='values').map(c=>[c.start,c.end]),[[1,200],[201,201],[1,1]]);
});
test('master rejects genuinely changing revisions without replacing the prior master',async()=>{
 const network=fakeApi({'resolve':()=>({token:'token',sheetId:'s'}),'sheet-info':()=>({sheets:[{sheet_id:'s',grid_properties:{row_count:201,column_count:1}}]}),'values':b=>({revision:b.start===1?1:2,valueRange:{values:[['红人ID']]}})}),e=environment(network.fetch);
 const {jobId}=await e.adapter.master('start',{url:'https://example.feishu.cn/sheets/token?sheet=s'});let status;for(let i=0;i<30;i++){status=await e.adapter.master('status',{jobId});if(status.state!=='reading')break;await new Promise(r=>setTimeout(r,5));}assert.equal(status.state,'error');assert.match(status.error,/已更新/);await assert.rejects(e.adapter.master('result',{jobId}),/尚未读完/);
});
test('201 new creators write in bounded batches after confirmation',async()=>{
 const network=fakeApi(),e=environment(network.fetch);network.setRemote([]);await prepare(e);
 e.data.set('personal',Array.from({length:201},(_,i)=>({...row,id:'id'+i,handle:'creator'+i})));const p=await e.adapter.feishu('preview');assert.equal(p.rows.length,20);assert.equal(p.creates,201);
 await e.adapter.feishu('execute',{token:p.token});assert.deepEqual(network.calls.filter(c=>c.action==='write').map(c=>c.records.length),[200,1]);
});
test('uncertain creation persists intent and never blindly creates another base',async()=>{
 let count=0;const network=fakeApi({'create-base':()=>{count++;throw Error('connection lost');}}),e=environment(network.fetch);e.data.set('personal',[row]);
 const p=await e.adapter.feishu('prepare-create',{name:'QA Base',tableName:'QA Table'});await assert.rejects(e.adapter.feishu('create',{token:p.token}),/未确认/);assert.equal(count,1);assert.equal(e.data.get('meta/feishu-create-intent').phase,'uncertain');
 await assert.rejects(e.adapter.feishu('prepare-create',{name:'QA Base',tableName:'QA Table'}),/结果未确认/);assert.equal(count,1);
});
test('created base is retained when import fails and retry reuses the same table',async()=>{
 let count=0,fail=true;const network=fakeApi({'create-base':()=>{count++;return {app:{app_token:'app',url:'https://qa.feishu.cn/base/app'}};},'create-table':()=>({table_id:'tbl'}),write:()=>{if(fail)throw Error('connection lost');return {};}}),e=environment(network.fetch);e.data.set('personal',[row]);
 const p=await e.adapter.feishu('prepare-create',{name:'QA Base',tableName:'QA Table'});await assert.rejects(e.adapter.feishu('create',{token:p.token}),/新表地址已保留/);assert.equal(count,1);assert.equal(e.data.get('meta/feishu-create-intent').phase,'created');
 fail=false;const retry=await e.adapter.feishu('prepare-create',{name:'ignored',tableName:'ignored'});assert.equal(retry.resume,true);await e.adapter.feishu('create',{token:retry.token});assert.equal(count,1);assert.equal(network.calls.filter(c=>c.action==='create-table').length,1);
});
