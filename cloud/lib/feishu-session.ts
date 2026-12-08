import {createCipheriv,createDecipheriv,createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {publicHttps} from './public-https';

export const FEISHU_ORIGIN:string=process.env.FEISHU_APP_ORIGIN||'https://tiktok-creator-workbench-web.vercel.app';
export const CALLBACK:string=FEISHU_ORIGIN+'/api/feishu?action=callback';
export const SCOPES:string='offline_access sheets:spreadsheet:read sheets:spreadsheet.meta:read wiki:node:read base:app:create base:app:read base:table:create base:table:read base:field:read base:field:update base:record:read base:record:create base:record:update';
const SESSION:string='__Host-creator-feishu',STATE:string='__Host-creator-feishu-state';
const SESSION_PARTS:number=5,PART_SIZE:number=3300;
interface LoginState {state:string;verifier:string;expiresAt:number}
type TokenVersion='v2'|'v3';
export interface FeishuSession {accessToken:string;refreshToken:string;expiresAt:number;refreshExpiresAt:number;openId:string;name:string;tokenVersion?:TokenVersion}
type AuthStage='config'|'state'|'token'|'account'|'session';
export class FeishuAuthError extends Error {
 constructor(public readonly stage:AuthStage,public readonly code:string,message:string){super(message);this.name='FeishuAuthError';}
}
class FeishuServiceError extends Error {
 constructor(message:string,public readonly providerCode:number){super(message);}
}
export function authFailure(error:unknown):{stage:AuthStage;code:string;message:string}{
 return error instanceof FeishuAuthError?{stage:error.stage,code:error.code,message:error.message}:{stage:'session',code:'FEISHU_CALLBACK_UNEXPECTED',message:'飞书登录处理未完成，请返回工作台重新连接；若再次失败，请提供本页排查码。'};
}
export function configured():boolean{return !!(process.env.FEISHU_APP_ID&&process.env.FEISHU_APP_SECRET&&process.env.FEISHU_COOKIE_SECRET&&Buffer.from(process.env.FEISHU_COOKIE_SECRET,'base64').length===32);}
function key():Buffer{if(!configured())throw Error('飞书云端授权尚未配置，请联系工作台管理员');return Buffer.from(process.env.FEISHU_COOKIE_SECRET||'','base64');}
export function seal(value:unknown,purpose:string):string{
 const iv:Buffer=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key(),iv);cipher.setAAD(Buffer.from('creator-feishu-v1:'+purpose));
 return Buffer.concat([iv,cipher.update(JSON.stringify(value),'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64url');
}
export function unseal(value:string,purpose:string):unknown{
 const raw:Buffer=Buffer.from(value,'base64url');if(raw.length<29||raw.length>12000)throw Error('授权会话无效');
 const decipher=createDecipheriv('aes-256-gcm',key(),raw.subarray(0,12));decipher.setAAD(Buffer.from('creator-feishu-v1:'+purpose));decipher.setAuthTag(raw.subarray(-16));
 return JSON.parse(Buffer.concat([decipher.update(raw.subarray(12,-16)),decipher.final()]).toString('utf8')) as unknown;
}
function readCookie(req:IncomingMessage,name:string):string{return (req.headers.cookie||'').split(';').map((v:string)=>v.trim()).find((v:string)=>v.startsWith(name+'='))?.slice(name.length+1)||'';}
function cookie(res:ServerResponse,name:string,value:string,seconds:number):void{
 const existing=res.getHeader('Set-Cookie'),list:string[]=Array.isArray(existing)?existing.map(String):existing?[String(existing)]:[];
 res.setHeader('Set-Cookie',[...list,`${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.max(0,Math.floor(seconds))}`]);
}
export function logout(res:ServerResponse):void{cookie(res,SESSION,'',0);cookie(res,STATE,'',0);for(let i:number=0;i<SESSION_PARTS;i++)cookie(res,SESSION+'-'+i,'',0);}
export function sameOrigin(req:IncomingMessage):void{if(req.headers.origin!==FEISHU_ORIGIN||req.headers['x-workbench-client']!=='tiktok-creator-web')throw Error('请从工作台网页发起飞书操作');}
export function beginLogin(res:ServerResponse):string{
 key();const state:LoginState={state:randomBytes(32).toString('base64url'),verifier:randomBytes(48).toString('base64url'),expiresAt:Date.now()+600000};
 cookie(res,STATE,seal(state,'state'),600);const url:URL=new URL('https://accounts.feishu.cn/open-apis/authen/v1/authorize');
 for(const [name,value]of Object.entries({client_id:process.env.FEISHU_APP_ID||'',response_type:'code',redirect_uri:CALLBACK,scope:SCOPES,state:state.state,code_challenge:createHash('sha256').update(state.verifier).digest('base64url'),code_challenge_method:'S256'}))url.searchParams.set(name,value);
 return url.href;
}
export async function feishuJSON(path:string,token:string,body?:unknown,method?:'GET'|'POST'|'PUT'):Promise<Record<string,unknown>>{
 const result=await publicHttps('https://open.feishu.cn'+path,{headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),method,timeout:45000,maxBytes:2800000});
 let value:Record<string,unknown>;try{value=JSON.parse(result.body.toString('utf8')) as Record<string,unknown>;}catch{throw Error('飞书返回内容不完整，本次操作未确认完成');}
 if(result.status!==200||value.code!==0){const message:string=typeof value.msg==='string'?value.msg:'请求未完成';throw new FeishuServiceError(`飞书接口 ${String(value.code||result.status)}：${message.replaceAll(token,'[已隐藏]').slice(0,220)}`,typeof value.code==='number'?value.code:result.status);}
 return value.data&&typeof value.data==='object'?value.data as Record<string,unknown>:{};
}
async function tokenRequest(body:Record<string,string>,version:TokenVersion='v2'):Promise<Record<string,unknown>>{
 let result:Awaited<ReturnType<typeof publicHttps>>;
 // Feishu's obtain-oauth-code documentation pairs this authorize page's PKCE
 // flow with v2. Do not retry an authorization code against another endpoint.
 const endpoint:string=version==='v2'?'https://open.feishu.cn/open-apis/authen/v2/oauth/token':'https://accounts.feishu.cn/oauth/v3/token';
 const fields:Record<string,string>={client_id:process.env.FEISHU_APP_ID||'',client_secret:process.env.FEISHU_APP_SECRET||'',...body};
 const payload:string=version==='v2'?JSON.stringify(fields):new URLSearchParams(fields).toString();
 try{result=await publicHttps(endpoint,{body:payload,headers:{'Content-Type':version==='v2'?'application/json; charset=utf-8':'application/x-www-form-urlencoded','Content-Length':String(Buffer.byteLength(payload))},timeout:30000,maxBytes:100000});}
 catch{throw new FeishuAuthError('token','FEISHU_TOKEN_NETWORK','工作台云端连接飞书授权服务失败，请稍后从工作台重新连接。');}
 let value:Record<string,unknown>;
 try{value=JSON.parse(result.body.toString('utf8')) as Record<string,unknown>;if(!value||typeof value!=='object'||Array.isArray(value))throw Error();}
 catch{throw new FeishuAuthError('token','FEISHU_TOKEN_RESPONSE','飞书授权服务未返回完整结果，请从工作台重新连接。');}
 if(result.status!==200||value.code!==0||typeof value.access_token!=='string'||!value.access_token){
  const code:number=typeof value.code==='number'&&Number.isSafeInteger(value.code)?value.code:result.status;
  const messages:Record<number,string>={20002:'云端飞书应用凭据不匹配，需要维护者修正；无需修改你的 API 配置。',20003:'本次飞书授权已失效或被使用，请回工作台重新连接，不要刷新授权结果页。',20004:'飞书授权已超时，请回工作台重新连接。',20009:'当前企业尚未安装此飞书应用，请联系应用管理员。',20010:'当前飞书账号不在应用可用范围内，请联系应用管理员。',20024:'飞书授权与云端应用不匹配，需要维护者核对应用配置。',20049:'本次飞书授权的安全校验未通过，请回工作台重新连接。',20065:'本次授权已被使用，请回工作台重新连接，不要刷新授权结果页。',20068:'飞书授权范围与请求不一致，需要维护者核对权限。',20069:'飞书应用尚未启用，请联系应用管理员。',20071:'飞书回调地址与授权时不一致，需要维护者修正。'};
  throw new FeishuAuthError('token','FEISHU_TOKEN_'+code,messages[code]||'飞书未确认本次授权，请返回工作台重新连接；再次失败时提供本页排查码。');
 }
 return value;
}
function tokenSession(value:Record<string,unknown>,prior:Partial<FeishuSession>={}):FeishuSession{
 if(value.token_type&&String(value.token_type).toLowerCase()!=='bearer')throw new FeishuAuthError('token','FEISHU_TOKEN_TYPE','此飞书凭据绑定设备，请通过网页重新授权。');
 const expires:number=Number(value.expires_in),refreshExpires:number=Number(value.refresh_token_expires_in);
 if(!Number.isFinite(expires)||expires<=0)throw new FeishuAuthError('token','FEISHU_TOKEN_EXPIRY','飞书未返回有效授权期限，请重新连接。');
 return {accessToken:String(value.access_token),refreshToken:typeof value.refresh_token==='string'?value.refresh_token:prior.refreshToken||'',expiresAt:Date.now()+expires*1000,refreshExpiresAt:Number.isFinite(refreshExpires)&&refreshExpires>0?Date.now()+refreshExpires*1000:prior.refreshExpiresAt||0,openId:prior.openId||'',name:prior.name||'',tokenVersion:prior.tokenVersion||'v2'};
}
function saveSession(res:ServerResponse,value:FeishuSession):void{
 const ttl:number=Math.min((Math.max(value.expiresAt,value.refreshExpiresAt)-Date.now())/1000,30*86400),encoded:string=seal(value,'session');
 if(encoded.length>16000)throw new FeishuAuthError('session','FEISHU_SESSION_SIZE','飞书授权信息超过登录存储上限，需要维护者调整会话存储。');
 const parts:number=encoded.length>PART_SIZE?Math.ceil(encoded.length/PART_SIZE):0;
 cookie(res,SESSION,parts?'chunks.'+parts:encoded,ttl);
 for(let i:number=0;i<SESSION_PARTS;i++)cookie(res,SESSION+'-'+i,i<parts?encoded.slice(i*PART_SIZE,(i+1)*PART_SIZE):'',i<parts?ttl:0);
}
function readSessionCookie(req:IncomingMessage):string{
 const value:string=readCookie(req,SESSION);if(!value.startsWith('chunks.'))return value;
 const parts:number=Number(value.slice(7));if(!Number.isInteger(parts)||parts<1||parts>SESSION_PARTS)return 'invalid';
 return Array.from({length:parts},(_v:unknown,i:number)=>readCookie(req,SESSION+'-'+i)).join('');
}
export async function finishLogin(req:IncomingMessage,res:ServerResponse,url:URL):Promise<void>{
 if(!configured())throw new FeishuAuthError('config','FEISHU_CONFIG','云端飞书授权配置未生效，需要维护者检查。');
 const raw:string=readCookie(req,STATE);if(!raw)throw new FeishuAuthError('state','FEISHU_STATE_MISSING','未找到发起授权的浏览器会话。请回到原工作台窗口重新连接，并在同一浏览器完成授权。');
 let stored:LoginState;
 try{stored=unseal(raw,'state') as LoginState;}catch{throw new FeishuAuthError('state','FEISHU_STATE_INVALID','授权会话校验失败，请回工作台重新连接；无需清除名单或网站数据。');}
 const state:string=url.searchParams.get('state')||'';
 cookie(res,STATE,'',0);
 if(!stored||typeof stored.state!=='string'||typeof stored.verifier!=='string'||typeof stored.expiresAt!=='number'||stored.expiresAt<Date.now()||!state||Buffer.byteLength(state)!==Buffer.byteLength(stored.state)||!timingSafeEqual(Buffer.from(state),Buffer.from(stored.state)))throw new FeishuAuthError('state','FEISHU_STATE_MISMATCH','授权校验失败：已超时或与当前连接不一致。请从工作台重新连接，并使用最后打开的授权窗口。');
 if(url.searchParams.has('error'))throw new FeishuAuthError('state','FEISHU_CONSENT_DENIED','飞书未获得你的授权，可返回工作台重新连接。');
 const code:string=url.searchParams.get('code')||'';if(!code||code.length>4000)throw new FeishuAuthError('token','FEISHU_CODE_MISSING','飞书未返回有效授权码，请从工作台重新连接。');
 const session:FeishuSession=tokenSession(await tokenRequest({grant_type:'authorization_code',code,redirect_uri:CALLBACK,code_verifier:stored.verifier},'v2'),{tokenVersion:'v2'});
 let user:Record<string,unknown>;
 try{user=await feishuJSON('/open-apis/authen/v1/user_info',session.accessToken);}
 catch(error:unknown){const providerCode:number=error instanceof FeishuServiceError?error.providerCode:0;throw new FeishuAuthError('account','FEISHU_ACCOUNT_'+(providerCode||'NETWORK'),'飞书已返回授权，但读取登录账号失败；请从工作台重新连接，再次失败时提供本页排查码。');}
 if(typeof user.open_id!=='string'||!user.open_id)throw new FeishuAuthError('account','FEISHU_ACCOUNT_EMPTY','飞书未返回已授权账号标识，需要维护者检查登录接口。');session.openId=user.open_id;session.name=String(user.name||'飞书用户');saveSession(res,session);
}
export async function getSession(req:IncomingMessage,res:ServerResponse):Promise<FeishuSession|null>{
 const raw:string=readSessionCookie(req);if(!raw||!configured())return null;let session:FeishuSession;
 try{session=unseal(raw,'session') as FeishuSession;}catch{logout(res);return null;}
 if(!session||typeof session.openId!=='string'||!session.openId||typeof session.accessToken!=='string'||!session.accessToken||typeof session.refreshToken!=='string'||!Number.isFinite(session.expiresAt)||!Number.isFinite(session.refreshExpiresAt)){logout(res);return null;}
 if(session.expiresAt>Date.now()+60000)return session;
 if(!session.refreshToken||session.refreshExpiresAt<=Date.now()){logout(res);return null;}
 try{const version:TokenVersion=session.tokenVersion||'v3';session=tokenSession(await tokenRequest({grant_type:'refresh_token',refresh_token:session.refreshToken},version),{...session,tokenVersion:version});saveSession(res,session);return session;}
 catch{logout(res);throw Error('飞书授权已过期，请重新连接飞书；已保存名单保留');}
}
