import type {IncomingMessage,ServerResponse} from 'node:http';
import {z} from 'zod';
import {feishuRequestSchema,type FeishuRequest} from '../lib/api-interface';
import {FEISHU_ORIGIN,configured,beginLogin,finishLogin,getSession,logout,sameOrigin,feishuJSON,authFailure} from '../lib/feishu-session';

interface ApiRequest extends IncomingMessage {body?:unknown}
const object=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const column=(n:number):string=>{let s:string='';while(n>0){n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26);}return s;};
export async function nativeAction(input:FeishuRequest,access:string):Promise<unknown>{
 const call=(path:string,body?:unknown,method?:'GET'|'POST'|'PUT')=>feishuJSON(path,access,body,method);
 if(input.action==='resolve'){
  const url:URL=new URL(input.url);if(url.protocol!=='https:'||url.username||url.password||url.port||!/(^|\.)feishu\.cn$/u.test(url.hostname))throw Error('请粘贴飞书的完整 HTTPS 链接');
  const match=url.pathname.match(/^\/(wiki|sheets|base)\/([a-zA-Z0-9]+)\/?$/u);if(!match)throw Error('请提供飞书电子表格、知识库或多维表格链接');
  let kind:string=match[1],token:string=match[2];
  if(kind==='wiki'){const node=object((await call('/open-apis/wiki/v2/spaces/get_node?token='+token)).node);kind=String(node.obj_type);token=String(node.obj_token||'');}
  if(!token||!['sheets','sheet','base','bitable'].includes(kind))throw Error('此知识库节点不属于电子表格或多维表格');
  if(input.kind==='sheet'&&!['sheets','sheet'].includes(kind)||input.kind==='base'&&!['base','bitable'].includes(kind))throw Error(input.kind==='sheet'?'总表读取需要电子表格链接':'同步需要多维表格链接（/base/）');
  return {token,sheetId:url.searchParams.get('sheet')||'',tableId:url.searchParams.get('table')||''};
 }
 if(input.action==='sheet-info'){
  const meta=await call('/open-apis/sheets/v3/spreadsheets/'+input.token),sheets=await call('/open-apis/sheets/v3/spreadsheets/'+input.token+'/sheets/query');
  return {spreadsheet:meta.spreadsheet||{},sheets:sheets.sheets||[]};
 }
 if(input.action==='values'){
  if(input.end<input.start||input.end-input.start+1>200||input.columns*(input.end-input.start+1)>50000)throw Error('读取区域过大，请分段读取');
  return call('/open-apis/sheets/v2/spreadsheets/'+input.token+'/values/'+encodeURIComponent(input.sheetId+'!A'+input.start+':'+column(input.columns)+input.end)+'?valueRenderOption=ToString&dateTimeRenderOption=FormattedString');
 }
 if(input.action==='tables')return call('/open-apis/bitable/v1/apps/'+input.baseToken+'/tables?page_size=100');
 if('baseToken'in input&&'tableId'in input){
  const path:string='/open-apis/bitable/v1/apps/'+input.baseToken+'/tables/'+input.tableId;
  if(input.action==='fields')return call(path+'/fields?page_size=100');
  if(input.action==='records')return call(path+'/records?page_size=200'+(input.pageToken?'&page_token='+encodeURIComponent(input.pageToken):''));
  if(input.action==='options')return call(path+'/fields/'+input.fieldId,{field_name:input.fieldName,type:input.fieldType,property:{options:input.options}},'PUT');
  if(input.action==='write'){
   if(input.kind==='update'&&input.records.some(r=>!r.record_id)||input.kind==='create'&&input.records.some(r=>r.record_id))throw Error('写入记录标识不正确');
   const result=await call(path+'/records/batch_'+input.kind,{records:input.records});
   if(!Array.isArray(result.records)||result.records.length!==input.records.length)throw Error('飞书未确认全部写入记录，请重新预览核对后继续');return result;
  }
 }
 if(input.action==='create-base')return call('/open-apis/bitable/v1/apps',{name:input.name,time_zone:'Asia/Shanghai'});
 if(input.action==='create-table')return call('/open-apis/bitable/v1/apps/'+input.baseToken+'/tables',{table:{name:input.name,default_view_name:'全部记录',fields:input.fields}});
 throw Error('不支持的飞书操作');
}
export default async function handler(req:ApiRequest,res:ServerResponse):Promise<void>{
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
 const send=(status:number,value:unknown):void=>{res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(value));};
 const url:URL=new URL(req.url||'/',FEISHU_ORIGIN);
 if(req.method==='GET'&&url.searchParams.get('action')==='callback'){
  let message:string='飞书已连接，可以返回工作台读取或同步。',success:boolean=true,reference:string='';
  try{await finishLogin(req,res,url);}catch(error:unknown){const failure=authFailure(error);message=failure.message;reference=failure.code;success=false;res.statusCode=400;console.warn(JSON.stringify({event:'feishu-oauth-callback-failed',stage:failure.stage,code:failure.code}));}
  const escape=(value:string):string=>value.replace(/[&<>"']/gu,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]||''));
  res.setHeader('Content-Type','text/html; charset=utf-8');res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
  res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>飞书连接</title><style>body{font:16px system-ui;max-width:540px;margin:12vh auto;padding:24px;line-height:1.7}a{color:#6953ce}small{color:#667085}</style><h1 style="font-size:22px">'+(success?'飞书已连接':'飞书连接未完成')+'</h1><p>'+escape(message)+'</p>'+(reference?'<p><small>排查码：'+escape(reference)+'</small></p>':'')+'<a href="/">返回工作台</a><script>if(window.opener){window.opener.postMessage({type:"creator-feishu-auth",success:'+success+'},'+JSON.stringify(FEISHU_ORIGIN)+');'+(success?'window.close();':'')+'}</script></html>');return;
 }
 if(req.method!=='POST'){send(405,{ok:false,error:{message:'请从工作台发起飞书操作'}});return;}
 try{
  sameOrigin(req);if(Buffer.byteLength(JSON.stringify(req.body||{}))>2500000)throw Error('请求内容过大');
  const input:FeishuRequest=feishuRequestSchema.parse(req.body);
  if(input.action==='logout'){logout(res);send(200,{ok:true,result:{authenticated:false}});return;}
  if(input.action==='connect'){send(200,{ok:true,result:{url:beginLogin(res)}});return;}
  const session=await getSession(req,res);
  if(input.action==='account'){send(200,{ok:true,result:{configured:configured(),authenticated:!!session,name:session?.name||'',openId:session?.openId||'',message:session?'飞书已连接':configured()?'请先点击“连接飞书”':'飞书云端授权尚未配置，请联系工作台管理员'}});return;}
  if(!session){send(401,{ok:false,error:{message:'请先点击“连接飞书”完成授权'}});return;}
  if('expectedOpenId'in input&&input.expectedOpenId!==session.openId)throw Error('飞书账号已切换，请重新检测并预览');
  send(200,{ok:true,result:await nativeAction(input,session.accessToken)});
 }catch(e:unknown){const message:string=e instanceof z.ZodError?'飞书请求格式不正确，请重新检测连接':e instanceof Error?e.message:'飞书请求未完成';send(400,{ok:false,error:{message:message.slice(0,320)}});}
}
