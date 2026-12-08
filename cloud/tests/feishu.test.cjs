'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const transport=require('../.test-build/lib/public-https.js');
const auth=require('../.test-build/lib/feishu-session.js'),handler=require('../.test-build/api/feishu.js').default,{nativeAction}=require('../.test-build/api/feishu.js');
process.env.FEISHU_APP_ID='test-client';process.env.FEISHU_APP_SECRET='test-server-secret';process.env.FEISHU_COOKIE_SECRET=crypto.randomBytes(32).toString('base64');
const response=()=>({headers:{},statusCode:200,setHeader(k,v){this.headers[k]=v;},getHeader(k){return this.headers[k];},end(v){this.body=v;}});
const session=(id='userA')=>({accessToken:'access-'+id,refreshToken:'refresh-'+id,expiresAt:Date.now()+7200000,refreshExpiresAt:Date.now()+86400000,openId:id,name:id});
const cookieFor=s=>'__Host-creator-feishu='+auth.seal(s,'session');
const request=(body,sessionValue=session(),origin=auth.FEISHU_ORIGIN)=>({method:'POST',url:'/api/feishu',body,headers:{origin,'x-workbench-client':'tiktok-creator-web',cookie:cookieFor(sessionValue)}});
const ok=data=>({status:200,body:Buffer.from(JSON.stringify({code:0,data})),contentType:'application/json'});
async function fake(run,fn){const old=transport.publicHttps;transport.publicHttps=run;try{return await fn();}finally{transport.publicHttps=old;}}

test('encrypted cookies reject tampering and purpose confusion; independent users remain isolated',()=>{
 const a=auth.seal(session(),'session'),b=auth.seal(session('userB'),'session');assert.equal(auth.unseal(a,'session').openId,'userA');assert.equal(auth.unseal(b,'session').openId,'userB');
 assert.ok(!a.includes('access-'));assert.throws(()=>auth.unseal(a,'state'));assert.throws(()=>auth.unseal(a.slice(0,-10)+'0123456789','session'));
});
test('OAuth uses random state, PKCE and exact callback; mismatched state never exchanges code',async()=>{
 const res=response(),url=new URL(auth.beginLogin(res)),cookies=res.headers['Set-Cookie'];assert.equal(url.searchParams.get('redirect_uri'),auth.CALLBACK);assert.equal(url.searchParams.get('code_challenge_method'),'S256');assert.equal(url.searchParams.get('client_id'),'test-client');
 assert.match(cookies[0],/HttpOnly; Secure; SameSite=Lax/);const stateCookie=cookies[0].split(';')[0],stored=auth.unseal(stateCookie.split('=')[1],'state');
 assert.equal(url.searchParams.get('code_challenge'),crypto.createHash('sha256').update(stored.verifier).digest('base64url'));
 await fake(()=>{throw Error('must not call');},async()=>{await assert.rejects(auth.finishLogin({headers:{cookie:stateCookie}},response(),new URL(auth.CALLBACK+'&code=code&state=wrong')),/校验失败/);});
});
test('OAuth exchange saves HttpOnly encrypted session and sends PKCE verifier only to Feishu',async()=>{
 const begin=response(),url=new URL(auth.beginLogin(begin)),stateCookie=begin.headers['Set-Cookie'][0].split(';')[0],seen=[];
 await fake(async(url,opts)=>{seen.push({url,opts});if(url.includes('/authen/v2/oauth/token'))return {status:200,body:Buffer.from(JSON.stringify({code:0,access_token:'new-access',refresh_token:'new-refresh',expires_in:7200,refresh_token_expires_in:604800,token_type:'Bearer'}))};return ok({open_id:'owner',name:'Example'});},async()=>{
  const res=response();await auth.finishLogin({headers:{cookie:stateCookie}},res,new URL(auth.CALLBACK+'&code=code&state='+url.searchParams.get('state')));
  const saved=res.headers['Set-Cookie'].find(c=>c.startsWith('__Host-creator-feishu='));assert.ok(saved);assert.ok(!saved.includes('new-access'));assert.equal(auth.unseal(saved.split(';')[0].split('=')[1],'session').openId,'owner');
 });const sent=JSON.parse(seen[0].opts.body);assert.equal(seen[0].url,'https://open.feishu.cn/open-apis/authen/v2/oauth/token');assert.equal(seen[0].opts.headers['Content-Type'],'application/json; charset=utf-8');assert.ok(sent.code_verifier);assert.equal(crypto.createHash('sha256').update(sent.code_verifier).digest('base64url'),url.searchParams.get('code_challenge'));assert.equal(seen[1].opts.headers.Authorization,'Bearer new-access');
});
test('account never returns tokens and cross-origin requests cannot read or write',async()=>{
 await fake(()=>{throw Error('must not call');},async()=>{const res=response();await handler(request({action:'account'}),res);const result=JSON.parse(res.body).result;assert.equal(result.openId,'userA');assert.equal(result.authenticated,true);assert.ok(!res.body.includes('access-userA'));
  const cross=response();await handler(request({action:'write'},session(),'https://evil.example'),cross);assert.equal(cross.statusCode,400);assert.match(cross.body,/工作台网页/);
 });
});
test('expired token refreshes with rotating credentials; malformed encrypted sessions are rejected',async()=>{
 await fake(async(url,opts)=>{assert.ok(url.includes('/oauth/v3/token'));assert.equal(new URLSearchParams(opts.body).get('refresh_token'),'refresh-userA');return {status:200,body:Buffer.from(JSON.stringify({code:0,access_token:'renewed',refresh_token:'rotated',expires_in:7200,refresh_token_expires_in:86400}))};},async()=>{
  const res=response(),s=await auth.getSession(request({}, {...session(),expiresAt:1}),res);assert.equal(s.accessToken,'renewed');assert.equal(s.refreshToken,'rotated');assert.ok(res.headers['Set-Cookie']);
 });
 assert.equal(await auth.getSession({headers:{cookie:cookieFor({...session(),expiresAt:'invalid'})}},response()),null);
});
test('writes verify expected account and bounded records before contacting Feishu',async()=>{
 await fake(()=>{throw Error('must not call');},async()=>{const res=response();await handler(request({action:'write',baseToken:'app',tableId:'tbl',expectedOpenId:'userB',kind:'create',records:[{fields:{id:'sample'}}]}),res);assert.match(res.body,/账号已切换/);
  const huge=response();await handler(request({action:'write',baseToken:'app',tableId:'tbl',expectedOpenId:'userA',kind:'create',records:Array.from({length:201},()=>({fields:{id:'sample'}}))}),huge);assert.match(huge.body,/格式不正确/);
 });
});
test('native resolver rejects arbitrary hosts and requests bounded computed sheet values',async()=>{
 await assert.rejects(nativeAction({action:'resolve',url:'https://evil.example/sheets/token',kind:'sheet'},'access'),/飞书/);
 await assert.rejects(nativeAction({action:'values',token:'a',sheetId:'s',start:1,end:201,columns:20},'access'),/分段/);
 await fake(async(url,options)=>{assert.equal(new URL(url).hostname,'open.feishu.cn');assert.ok(url.includes('A1%3AT20'));assert.ok(url.includes('valueRenderOption=ToString'));assert.equal(options.headers.Authorization,'Bearer access');return ok({revision:3,valueRange:{values:[['红人ID']]}});},()=>nativeAction({action:'values',token:'a',sheetId:'s',start:1,end:20,columns:20},'access'));
});
test('native field updates use PUT and preserve option identifiers',async()=>{
 await fake(async(url,opts)=>{assert.equal(opts.method,'PUT');assert.equal(JSON.parse(opts.body).property.options[0].id,'opt');return ok({});},()=>nativeAction({action:'options',baseToken:'app',tableId:'tbl',expectedOpenId:'userA',fieldId:'fld',fieldName:'状态',fieldType:3,options:[{id:'opt',name:'已申样'}]},'access'));
});
test('documented long OAuth tokens fit secure cookies and missing or altered parts are rejected',async()=>{
 const begin=response(),url=new URL(auth.beginLogin(begin)),stateCookie=begin.headers['Set-Cookie'][0].split(';')[0];
 const access=crypto.randomBytes(3000).toString('base64url'),refresh=crypto.randomBytes(3000).toString('base64url');
 await fake(async(endpoint)=>endpoint.includes('/authen/v2/oauth/token')?{status:200,body:Buffer.from(JSON.stringify({code:0,access_token:access,refresh_token:refresh,expires_in:7200,refresh_token_expires_in:604800,token_type:'Bearer'}))}:ok({open_id:'long-token-user',name:'Example'}),async()=>{
  const res=response();await auth.finishLogin({headers:{cookie:stateCookie}},res,new URL(auth.CALLBACK+'&code=long-code&state='+url.searchParams.get('state')));
  const cookies=res.headers['Set-Cookie'].filter(c=>!c.includes('Max-Age=0'));assert.ok(cookies.every(c=>c.length<4096));assert.ok(cookies.some(c=>c.startsWith('__Host-creator-feishu=chunks.')));
  const header=cookies.map(c=>c.split(';')[0]).join('; '),saved=await auth.getSession({headers:{cookie:header}},response());assert.equal(saved.accessToken,access);assert.equal(saved.refreshToken,refresh);
  const missing=cookies.filter(c=>!c.startsWith('__Host-creator-feishu-1=')).map(c=>c.split(';')[0]).join('; ');assert.equal(await auth.getSession({headers:{cookie:missing}},response()),null);
  const clear=response();auth.logout(clear);assert.ok(clear.headers['Set-Cookie'].filter(c=>c.startsWith('__Host-creator-feishu-')).every(c=>c.includes('Max-Age=0')));
 });
});

async function callbackFailure({cookie=true,tokenReply,userReply}={}){
 const begin=response(),url=new URL(auth.beginLogin(begin)),stateCookie=begin.headers['Set-Cookie'][0].split(';')[0],res=response(),logs=[];
 const warn=console.warn;console.warn=value=>logs.push(JSON.parse(value));
 try{await fake(async endpoint=>endpoint.includes('/authen/v2/oauth/token')?tokenReply:userReply,()=>handler({method:'GET',url:auth.CALLBACK+'&code=private-authorization-code&state='+url.searchParams.get('state'),headers:{cookie:cookie?stateCookie:''}},res));}
 finally{console.warn=warn;}
 return {res,logs};
}

test('callback identifies a missing login cookie without exposing the authorization URL',async()=>{
 const {res,logs}=await callbackFailure({cookie:false});assert.equal(res.statusCode,400);assert.match(res.body,/FEISHU_STATE_MISSING/);assert.match(res.body,/同一浏览器/);assert.ok(!res.body.includes('private-authorization-code'));assert.deepEqual(logs,[{event:'feishu-oauth-callback-failed',stage:'state',code:'FEISHU_STATE_MISSING'}]);
});

test('callback preserves a safe Feishu token rejection code and never echoes provider payloads',async()=>{
 const {res,logs}=await callbackFailure({tokenReply:{status:400,body:Buffer.from(JSON.stringify({code:20049,error_description:'<script>private-authorization-code test-server-secret</script>',access_token:'must-not-display'}))}});
 assert.equal(res.statusCode,400);assert.match(res.body,/FEISHU_TOKEN_20049/);assert.match(res.body,/安全校验/);for(const secret of ['private-authorization-code','test-server-secret','must-not-display'])assert.ok(!res.body.includes(secret)&&!JSON.stringify(logs).includes(secret));assert.equal(logs[0].stage,'token');
});

test('callback distinguishes a failed account lookup after successful token exchange',async()=>{
 const {res,logs}=await callbackFailure({tokenReply:{status:200,body:Buffer.from(JSON.stringify({code:0,access_token:'private-access',refresh_token:'private-refresh',expires_in:7200,refresh_token_expires_in:604800,token_type:'Bearer'}))},userReply:{status:200,body:Buffer.from(JSON.stringify({code:99991672,msg:'Missing permissions private-access'}))}});
 assert.equal(res.statusCode,400);assert.match(res.body,/FEISHU_ACCOUNT_99991672/);assert.match(res.body,/读取登录账号失败/);assert.ok(!res.body.includes('private-access')&&!res.body.includes('private-refresh'));assert.equal(logs[0].stage,'account');
});

test('unexpected callback failures do not reflect raw error messages',()=>{
 assert.deepEqual(auth.authFailure(Error('<script>secret</script>')),{stage:'session',code:'FEISHU_CALLBACK_UNEXPECTED',message:'飞书登录处理未完成，请返回工作台重新连接；若再次失败，请提供本页排查码。'});
});

test('new PKCE sessions refresh on v2 and never replay a rejected authorization code on v3',async()=>{
 let calls=0;
 await fake(async(url,opts)=>{calls++;assert.equal(url,'https://open.feishu.cn/open-apis/authen/v2/oauth/token');assert.equal(JSON.parse(opts.body).refresh_token,'refresh-userA');return {status:200,body:Buffer.from(JSON.stringify({code:0,access_token:'renewed',refresh_token:'rotated',expires_in:7200,refresh_token_expires_in:86400}))};},async()=>{
  const renewed=await auth.getSession(request({}, {...session(),expiresAt:1,tokenVersion:'v2'}),response());assert.equal(renewed.tokenVersion,'v2');
 });assert.equal(calls,1);
 const begin=response(),login=new URL(auth.beginLogin(begin)),stateCookie=begin.headers['Set-Cookie'][0].split(';')[0];calls=0;
 await fake(async endpoint=>{calls++;assert.equal(endpoint,'https://open.feishu.cn/open-apis/authen/v2/oauth/token');return {status:400,body:Buffer.from(JSON.stringify({code:20049}))};},async()=>{
  await assert.rejects(auth.finishLogin({headers:{cookie:stateCookie}},response(),new URL(auth.CALLBACK+'&code=one-time-code&state='+login.searchParams.get('state'))),e=>e.code==='FEISHU_TOKEN_20049');
 });assert.equal(calls,1);
});
